"""Knowledge service: in-memory cache + CRUD + import/export/backup.

Persistence is delegated to a Repository, so the storage backend can be swapped
without touching this module or the frontend.

Phase 3 的三条硬规则：

1. **先校验、后落盘**：领域存在、父级存在且同领域、无自引用/环、关联节点有效。
2. **先落盘、后提交内存**：任何写操作都先构造候选状态，持久化成功之后才替换
   内存；持久化失败时内存保持原样，不会出现「界面有、磁盘没有」。
3. **队列批准不产生重复节点**：节点写入失败或队列写入失败都会回到操作前状态。

所有失败都以 RepositoryError（存储层）或 ValueError（业务校验）抛出，由 API
层转成明确的 4xx/5xx，绝不静默吞掉。
"""
import copy
import json
import logging
import os
import threading
import uuid
from datetime import datetime
from pathlib import Path
from typing import List, Optional

from . import frontmatter
from .config import BACKUP_DIR, KNOWLEDGE_NODES_DIR
from .repository import Repository, RepositoryError

log = logging.getLogger("kg.store")

# 可写字段（create/update 共用）。顺序即落盘顺序，便于 diff 稳定。
NODE_FIELDS = (
    "title",
    "englishName",
    "domainId",
    "parentId",
    "stage",
    "tags",
    "relations",
    "content",
)

# update_node 的哨兵：区分「字段未提交」与「显式提交 null」。
UNSET = object()


def _new_id(prefix: str) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:12]}"


class Store:
    def __init__(self, repository: Repository, domains_file: Path) -> None:
        self.repo = repository
        self.domains_file = domains_file
        self.domains: List[dict] = []
        self.nodes: List[dict] = []
        self.queue: List[dict] = []
        self._pristine_nodes: List[dict] = []
        self._pristine_queue: List[dict] = []
        self._lock = threading.Lock()
        self._load()

    # --- load / reset ------------------------------------------------------
    def _load(self) -> None:
        self.domains = self._read_domains()
        self.nodes = self.repo.load_nodes()
        self.queue = self.repo.load_queue()
        self._pristine_nodes = copy.deepcopy(self.nodes)
        self._pristine_queue = copy.deepcopy(self.queue)
        log.info(
            "store loaded: nodes=%d domains=%d queue=%d",
            len(self.nodes),
            len(self.domains),
            len(self.queue),
        )

    def _read_domains(self) -> List[dict]:
        if self.domains_file.exists():
            try:
                data = json.loads(self.domains_file.read_text(encoding="utf-8"))
                if isinstance(data, list):
                    return data
            except (json.JSONDecodeError, OSError) as e:
                log.error("domains.json 读取失败: %s", e)
        return []

    def _persist_domains(self) -> None:
        payload = json.dumps(self.domains, ensure_ascii=False, indent=2) + "\n"
        tmp = self.domains_file.with_suffix(self.domains_file.suffix + ".tmp")
        try:
            tmp.write_text(payload, encoding="utf-8")
            os.replace(tmp, self.domains_file)
        except OSError as e:
            try:
                if tmp.exists():
                    tmp.unlink()
            except OSError:
                pass
            raise OSError(f"领域数据保存失败: {self.domains_file} ({e})") from e

    def reset(self) -> None:
        """Restore the snapshot taken at load time and persist it."""
        with self._lock:
            nodes = copy.deepcopy(self._pristine_nodes)
            queue = copy.deepcopy(self._pristine_queue)
            self.repo.save_nodes(nodes)
            self.repo.save_queue(queue)
            self.nodes = nodes
            self.queue = queue

    # --- domains -----------------------------------------------------------
    def get_domains(self) -> List[dict]:
        return list(self.domains)

    def domain_exists(self, domain_id: str) -> bool:
        return any(d["id"] == domain_id for d in self.domains)

    def _default_domain(self) -> str:
        for d in self.domains:
            if d["id"] != "all":
                return d["id"]
        return "general"

    # --- validation --------------------------------------------------------
    def _validate_node(self, node: dict, all_nodes: Optional[List[dict]] = None) -> None:
        """业务校验，失败抛 ValueError，由 API 层转成 400。

        校验对象是「写入后的最终状态」，因此更新领域/父级时可以一次判断跨领域、
        自引用与成环，不必分多次。
        """
        nodes = self.nodes if all_nodes is None else all_nodes
        by_id = {n["id"]: n for n in nodes}
        node_id = node.get("id", "")

        domain_id = node.get("domainId")
        if not domain_id or not self.domain_exists(domain_id):
            raise ValueError(f"领域不存在: {domain_id}")

        parent_id = node.get("parentId")
        if parent_id:
            if parent_id == node_id:
                raise ValueError("父级节点不能是自身")
            parent = by_id.get(parent_id)
            if parent is None:
                raise ValueError(f"父级节点不存在: {parent_id}")
            if parent.get("domainId") != domain_id:
                raise ValueError("父级节点必须与当前节点属于同一领域")
            cur, guard = parent_id, 0
            while cur and guard < 200:
                guard += 1
                if cur == node_id:
                    raise ValueError("父级节点不能是自身的后代（会形成环）")
                cur = by_id.get(cur, {}).get("parentId")

        for rel in node.get("relations", []) or []:
            if rel == node_id:
                raise ValueError("关联节点不能是自身")
            if rel not in by_id:
                raise ValueError(f"关联节点不存在: {rel}")

    # --- transactional helpers --------------------------------------------
    def _commit_nodes(self, candidate: List[dict]) -> None:
        """先落盘、再换内存；落盘失败时内存保持原样。"""
        self.repo.save_nodes(candidate)
        with self._lock:
            self.nodes = candidate

    def _commit_queue(self, candidate: List[dict]) -> None:
        self.repo.save_queue(candidate)
        with self._lock:
            self.queue = candidate

    # --- nodes -------------------------------------------------------------
    def get_nodes(self, domain: Optional[str] = None) -> List[dict]:
        if domain and domain != "all":
            return [n for n in self.nodes if n.get("domainId") == domain]
        return list(self.nodes)

    def get_node(self, node_id: str) -> Optional[dict]:
        return next((n for n in self.nodes if n["id"] == node_id), None)

    def search(self, q: str) -> List[dict]:
        ql = q.strip().lower()
        if not ql:
            return []
        out = []
        for n in self.nodes:
            hay = " ".join(
                [n.get("title", ""), n.get("englishName", ""), *n.get("tags", [])]
            ).lower()
            if ql in hay:
                out.append(n)
        return out

    def create_node(self, data: dict) -> dict:
        node = {
            "id": data.get("id") or _new_id("n"),
            "title": (data.get("title") or "").strip(),
            "englishName": data.get("englishName", ""),
            "domainId": data.get("domainId"),
            "parentId": data.get("parentId"),
            "stage": data.get("stage", "萌芽"),
            "tags": data.get("tags", []),
            "relations": data.get("relations", []),
            "content": data.get("content", ""),
        }
        if not node["title"]:
            raise ValueError("标题不能为空")
        if any(n["id"] == node["id"] for n in self.nodes):
            raise ValueError(f"节点 ID 已存在: {node['id']}")

        candidate = self.nodes + [node]
        self._validate_node(node, all_nodes=candidate)
        self._commit_nodes(candidate)
        log.info("node created: %s (%s)", node["id"], node["title"])
        return node

    def update_node(self, node_id: str, patch: dict) -> Optional[dict]:
        """应用补丁。键存在且值为 None 表示「显式清空」。

        调用方（API 层）用 `model_fields_set` 构造 patch，因此「没提交」与
        「提交了 null」在这里是可区分的。
        """
        current = self.get_node(node_id)
        if current is None:
            return None
        updated = dict(current)
        for key in NODE_FIELDS:
            if key in patch:
                updated[key] = patch[key]
        if not (updated.get("title") or "").strip():
            raise ValueError("标题不能为空")
        updated["title"] = updated["title"].strip()

        candidate = [updated if n["id"] == node_id else n for n in self.nodes]
        self._validate_node(updated, all_nodes=candidate)
        self._commit_nodes(candidate)
        log.info("node updated: %s", node_id)
        return updated

    def delete_node(self, node_id: str) -> bool:
        node = self.get_node(node_id)
        if node is None:
            return False
        candidate = []
        for n in self.nodes:
            if n["id"] == node_id:
                continue
            item = dict(n)
            if item.get("parentId") == node_id:
                item["parentId"] = None
            item["relations"] = [r for r in item.get("relations", []) if r != node_id]
            candidate.append(item)
        self._commit_nodes(candidate)
        log.info("node deleted: %s", node_id)
        return True

    # --- queue -------------------------------------------------------------
    def get_queue(self) -> List[dict]:
        return list(self.queue)

    def add_queue_item(self, data: dict) -> dict:
        item = {
            "id": _new_id("q"),
            "kind": data.get("kind", "inbox"),
            "title": (data.get("title") or "").strip(),
            "englishName": data.get("englishName", ""),
            "domainId": data.get("domainId", self._default_domain()),
            "tags": data.get("tags", []),
            "relations": data.get("relations", []),
            "content": data.get("content", ""),
            "reason": data.get("reason", ""),
        }
        if not item["title"]:
            raise ValueError("标题不能为空")
        self._commit_queue([item, *self.queue])
        return item

    def approve_queue_item(self, item_id: str) -> Optional[dict]:
        """把队列项转成正式节点。

        两个文件（Markdown + queue.json）没有跨文件事务，所以这里手工补偿：
        先写节点，失败即中止；队列写入失败就把节点写回原状 —— 保证不会出现
        「节点已入库、队列项还在」导致的重复创建。
        """
        item = next((q for q in self.queue if q["id"] == item_id), None)
        if item is None:
            return None

        node = {
            "id": _new_id("n"),
            "title": item["title"],
            "englishName": item.get("englishName", ""),
            "domainId": item.get("domainId") or self._default_domain(),
            "parentId": None,
            "stage": "萌芽",
            "tags": item.get("tags") or ["新入库"],
            "relations": [r for r in (item.get("relations") or []) if self.get_node(r) is not None],
            "content": item.get("content") or "经人工审核入库的知识词条。",
        }
        nodes_candidate = self.nodes + [node]
        queue_candidate = [q for q in self.queue if q["id"] != item_id]
        self._validate_node(node, all_nodes=nodes_candidate)

        self.repo.save_nodes(nodes_candidate)
        try:
            self.repo.save_queue(queue_candidate)
        except Exception:
            try:
                self.repo.save_nodes(self.nodes)
            except Exception as rollback_error:  # pragma: no cover - 双故障
                log.error("approve 回滚失败，数据可能不一致: %s", rollback_error)
            raise
        with self._lock:
            self.nodes = nodes_candidate
            self.queue = queue_candidate
        log.info("queue approved: %s -> %s", item_id, node["id"])
        return node

    def reject_queue_item(self, item_id: str) -> bool:
        if not any(q["id"] == item_id for q in self.queue):
            return False
        self._commit_queue([q for q in self.queue if q["id"] != item_id])
        return True

    # --- export / import ---------------------------------------------------
    def export_data(self) -> dict:
        with self._lock:
            return {
                "app": "knowledge-garden",
                "version": 1,
                "exported_at": datetime.now().isoformat(timespec="seconds"),
                "domains": copy.deepcopy(self.domains),
                "nodes": copy.deepcopy(self.nodes),
                "queue": copy.deepcopy(self.queue),
            }

    def import_data(self, data: dict) -> int:
        """Validate + repair an imported payload, persist, then apply.

        Raises ValueError on invalid structure BEFORE any write, so the current
        data is left untouched on invalid input.
        """
        if not isinstance(data, dict) or "nodes" not in data:
            raise ValueError("导入数据格式错误：缺少 nodes 字段")
        nodes = data.get("nodes")
        if not isinstance(nodes, list):
            raise ValueError("导入数据格式错误：nodes 必须是数组")
        if not nodes:
            raise ValueError("导入数据格式错误：nodes 不能为空")

        ids = set()
        for n in nodes:
            if not isinstance(n, dict):
                raise ValueError("导入数据格式错误：存在非对象词条")
            if not n.get("id") or not n.get("title"):
                raise ValueError("导入数据格式错误：存在缺少 id 或 title 的词条")
            ids.add(n["id"])

        fallback_domain = self._default_domain()
        clean_nodes = []
        for n in nodes:
            domain_id = n.get("domainId") or fallback_domain
            if not self.domain_exists(domain_id):
                domain_id = fallback_domain
            clean_nodes.append(
                {
                    "id": n["id"],
                    "title": n.get("title", ""),
                    "englishName": n.get("englishName", ""),
                    "domainId": domain_id,
                    "parentId": n.get("parentId") if n.get("parentId") in ids else None,
                    "stage": n.get("stage", "萌芽"),
                    "tags": n.get("tags") if isinstance(n.get("tags"), list) else [],
                    "relations": [
                        r for r in (n.get("relations") or []) if r in ids and r != n["id"]
                    ],
                    "content": n.get("content", ""),
                }
            )

        domains = data.get("domains")
        clean_domains = (
            [d for d in domains if isinstance(d, dict) and d.get("id") and d.get("label")]
            if isinstance(domains, list) and domains
            else copy.deepcopy(self.domains)
        )
        queue = data.get("queue")
        clean_queue = (
            [q for q in queue if isinstance(q, dict) and q.get("id") and q.get("title")]
            if isinstance(queue, list)
            else []
        )

        # 先写节点；队列写失败则把节点写回原状。
        self.repo.save_nodes(clean_nodes)
        try:
            self.repo.save_queue(clean_queue)
        except Exception:
            try:
                self.repo.save_nodes(self.nodes)
            except Exception as rollback_error:  # pragma: no cover
                log.error("import 回滚失败: %s", rollback_error)
            raise
        if isinstance(domains, list) and domains:
            previous = copy.deepcopy(self.domains)
            with self._lock:
                self.domains = clean_domains
            try:
                self._persist_domains()
            except OSError:
                with self._lock:
                    self.domains = previous
                raise
        with self._lock:
            self.nodes = clean_nodes
            self.queue = clean_queue
            self._pristine_nodes = copy.deepcopy(clean_nodes)
            self._pristine_queue = copy.deepcopy(clean_queue)
        log.info("data imported: %d nodes", len(clean_nodes))
        return len(clean_nodes)

    # --- backup / restore --------------------------------------------------
    def _nodes_dir(self) -> Optional[Path]:
        return getattr(self.repo, "nodes_dir", None) or KNOWLEDGE_NODES_DIR

    def backup(self) -> str:
        """完整备份：Markdown 权威源 + 领域 + 队列 + 清单。

        之前只写 nodes.json / queue.json / domains.json，Markdown 不在包里 —— 用户
        手改过 .md 时它就不是权威快照。现在直接把整个 nodes 目录复制进去。
        """
        base = datetime.now().strftime("%Y%m%d-%H%M%S")
        name = base
        n = 1
        while (BACKUP_DIR / name).exists():
            n += 1
            name = f"{base}-{n}"
        target = BACKUP_DIR / name
        target.mkdir(parents=True, exist_ok=False)

        nodes_dir = self._nodes_dir()
        markdown_count = 0
        if nodes_dir and nodes_dir.exists():
            dest = target / "knowledge" / "nodes"
            dest.mkdir(parents=True, exist_ok=True)
            for src in sorted(nodes_dir.glob("*.md")):
                (dest / src.name).write_bytes(src.read_bytes())
                markdown_count += 1

        data = self.export_data()
        (target / "domains.json").write_text(
            json.dumps(data["domains"], ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        (target / "nodes.json").write_text(
            json.dumps(data["nodes"], ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        (target / "queue.json").write_text(
            json.dumps(data["queue"], ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        (target / "manifest.json").write_text(
            json.dumps(
                {
                    "name": name,
                    "created_at": datetime.now().isoformat(timespec="seconds"),
                    "nodes": len(data["nodes"]),
                    "domains": len(data["domains"]),
                    "queue": len(data["queue"]),
                    "markdown_files": markdown_count,
                    "source": str(nodes_dir) if nodes_dir else None,
                },
                ensure_ascii=False,
                indent=2,
            )
            + "\n",
            encoding="utf-8",
        )
        log.info("backup created: %s (markdown=%d)", name, markdown_count)
        return name

    def list_backups(self) -> List[str]:
        if not BACKUP_DIR.exists():
            return []
        return sorted([d.name for d in BACKUP_DIR.iterdir() if d.is_dir()], reverse=True)

    def restore(self, name: str) -> bool:
        target = BACKUP_DIR / name
        if not target.exists():
            return False
        md_dir = target / "knowledge" / "nodes"
        nodes_file = target / "nodes.json"

        # 优先从 Markdown 恢复（权威源）；老备份只有 JSON 时回退。
        nodes: list[dict]
        if md_dir.exists() and any(md_dir.glob("*.md")):
            nodes = [
                frontmatter.parse(p.read_text(encoding="utf-8"))
                for p in sorted(md_dir.glob("*.md"))
            ]
        elif nodes_file.exists():
            nodes = json.loads(nodes_file.read_text(encoding="utf-8"))
        else:
            return False

        # 覆盖之前先给当前数据留一份（best-effort）。
        try:
            self.backup()
        except (OSError, RepositoryError):
            pass

        queue_file = target / "queue.json"
        queue = json.loads(queue_file.read_text(encoding="utf-8")) if queue_file.exists() else []
        domains_file = target / "domains.json"
        domains = (
            json.loads(domains_file.read_text(encoding="utf-8")) if domains_file.exists() else None
        )

        self.import_data({"nodes": nodes, "queue": queue, "domains": domains})
        log.info("backup restored: %s (%d nodes)", name, len(nodes))
        return True
