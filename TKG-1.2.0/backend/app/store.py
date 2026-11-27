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
import re
import threading
import uuid
from datetime import datetime
from pathlib import Path
from typing import List, Optional, Tuple
from urllib.parse import quote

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
    "notes",
    "linkStyles",
)

# update_node 的哨兵：区分「字段未提交」与「显式提交 null」。
UNSET = object()


def _new_id(prefix: str) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:12]}"


def _norm_title(title: str) -> str:
    """标题去重用的规范形：忽略大小写、空白与标点。"""
    return re.sub(r"[\s\W_]+", "", (title or "").lower())


def wiki_url(title: str, lang: str = "zh") -> str:
    """按词条名生成维基百科条目链接（空格转下划线，中文自动百分号编码）。"""
    slug = (title or "").strip().replace(" ", "_")
    return f"https://{lang}.wikipedia.org/wiki/{quote(slug)}"


def _md_link_text(text: str) -> str:
    return (text or "").replace("[", "［").replace("]", "］")


def _clean_link_styles(value) -> dict:
    """只保留 {对端 id: 'solid'|'dashed'}，避免脏值写进 Markdown。"""
    if not isinstance(value, dict):
        return {}
    return {
        str(peer): style
        for peer, style in value.items()
        if style in ("solid", "dashed") and peer
    }


def _expansion_notes(seed_title: str, title: str, english_name: str, reason: str) -> str:
    """新节点默认笔记：先记下 AI 发散理由，再固定挂上维基百科条目。"""
    lines = []
    if reason:
        lines.append(f"1. AI 扩展：由「{seed_title}」发散 — {reason}")
    else:
        lines.append(f"1. AI 扩展：由「{seed_title}」发散")
    lines.append(
        f"{len(lines) + 1}. 维基百科：[{_md_link_text(title)}]({wiki_url(title)})"
    )
    if english_name:
        lines.append(
            f"{len(lines) + 1}. English Wikipedia："
            f"[{_md_link_text(english_name)}]({wiki_url(english_name, 'en')})"
        )
    lines.append(f"{len(lines) + 1}. 待补充：")
    return "\n".join(lines)


class Store:
    def __init__(self, repository: Repository, domains_file: Path) -> None:
        self.repo = repository
        self.domains_file = domains_file
        self.domains: List[dict] = []
        self.nodes: List[dict] = []
        self.queue: List[dict] = []
        self._pristine_nodes: List[dict] = []
        self._pristine_queue: List[dict] = []
        # 本次运行期间新建/扩展出的节点（最新在前）。AI 候选生成优先带上它们，
        # 解决「刚建的词条在下一个词条里推荐不到」的问题。重启后清空即可。
        self._recent_ids: List[str] = []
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
            self._recent_ids = []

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

    def _remember(self, node_id: str) -> None:
        if node_id in self._recent_ids:
            self._recent_ids.remove(node_id)
        self._recent_ids.insert(0, node_id)
        del self._recent_ids[40:]

    def recent_ids(self, limit: int = 10) -> List[str]:
        """最近新建的节点 id（只保留本次运行期，最多 40 个）。"""
        return self._recent_ids[: max(1, limit)]

    def recent_nodes(self, limit: int = 10) -> List[dict]:
        out = []
        for nid in self.recent_ids(limit):
            node = self.get_node(nid)
            if node is not None:
                out.append(node)
        return out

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
            "notes": data.get("notes", ""),
            "linkStyles": _clean_link_styles(data.get("linkStyles")),
        }
        if not node["title"]:
            raise ValueError("标题不能为空")
        node["notes"] = (node.get("notes") or "").rstrip()
        if any(n["id"] == node["id"] for n in self.nodes):
            raise ValueError(f"节点 ID 已存在: {node['id']}")

        candidate = self.nodes + [node]
        self._validate_node(node, all_nodes=candidate)
        self._commit_nodes(candidate)
        self._remember(node["id"])
        log.info("node created: %s (%s)", node["id"], node["title"])
        return node

    def create_expansion(self, seed_id: str, items: List[dict]) -> Tuple[List[dict], dict]:
        """确认 AI 扩展：批量新建节点 + 与种子词条建立双向关联，一次落盘。

        规则：
        - 标题去重（与全库现有标题、本批内部都去重）；
        - 领域不存在时回落到种子领域；
        - 父级只接受真实存在且同领域的节点，否则回到种子（同领域）或留空；
        - 新节点一律与种子建立横向关联，种子的 relations 同步补齐；
        - 全部校验通过后才写盘，避免「建了一半」。
        """
        seed = self.get_node(seed_id)
        if seed is None:
            raise ValueError("种子词条不存在")
        if not isinstance(items, list) or not items:
            raise ValueError("没有可入库的扩展词条")
        if len(items) > 12:
            raise ValueError("一次最多入库 12 个扩展词条")

        existing = {_norm_title(n.get("title", "")) for n in self.nodes}
        by_id = {n["id"]: n for n in self.nodes}
        new_nodes: List[dict] = []

        for raw in items:
            title = (raw.get("title") or "").strip()
            if not title:
                raise ValueError("扩展词条名称不能为空")
            key = _norm_title(title)
            if key in existing:
                raise ValueError(f"词条已存在或重复：{title}")
            existing.add(key)

            domain_id = raw.get("domainId")
            if not domain_id or not self.domain_exists(domain_id):
                domain_id = seed["domainId"]

            parent_id = raw.get("parentId") or None
            if parent_id:
                parent = by_id.get(parent_id)
                if parent is None or parent.get("domainId") != domain_id:
                    parent_id = seed_id if seed["domainId"] == domain_id else None
            elif seed["domainId"] == domain_id:
                parent_id = seed_id

            english = (raw.get("englishName") or "").strip()
            reason = " ".join((raw.get("reason") or "").split())[:200]
            content = (raw.get("content") or raw.get("summary") or "").strip()
            notes = raw.get("notes")
            if not isinstance(notes, str) or not notes.strip():
                notes = _expansion_notes(seed["title"], title, english, reason)
            notes = notes.rstrip()
            tags = [str(t).strip()[:20] for t in (raw.get("tags") or []) if str(t).strip()][:5]

            node = {
                "id": _new_id("n"),
                "title": title,
                "englishName": english,
                "domainId": domain_id,
                "parentId": parent_id,
                "stage": "萌芽",
                "tags": tags,
                "relations": [seed_id],
                "content": content or "由 AI 知识扩展生成的关联词条。",
                "notes": notes,
                "linkStyles": {},
            }
            new_nodes.append(node)

        candidate = self.nodes + new_nodes
        for node in new_nodes:
            self._validate_node(node, all_nodes=candidate)

        new_ids = [n["id"] for n in new_nodes]
        seed_updated = dict(seed)
        seed_updated["relations"] = list(
            dict.fromkeys([*(seed.get("relations") or []), *new_ids])
        )
        candidate = [seed_updated if n["id"] == seed_id else n for n in candidate]
        self._validate_node(seed_updated, all_nodes=candidate)
        self._commit_nodes(candidate)
        for nid in new_ids:
            self._remember(nid)
        log.info("expansion: seed=%s created=%d", seed_id, len(new_nodes))
        return new_nodes, seed_updated

    def set_relation(
        self,
        source_id: str,
        target_id: str,
        linked: bool = True,
        style: Optional[str] = None,
    ) -> Tuple[dict, dict]:
        """建立 / 删除两个词条之间的横向关联（一次提交，双向同步）。

        - linked=True：两边 relations 互相补齐；style 为 solid/dashed 时把线型
          记录在 id 较小的一端（linkStyles[对端 id]），另一端清掉旧覆盖；
        - linked=False：两边都移除，并清掉两端的线型覆盖；
        - 任何一端不存在 / 自关联 → ValueError，不写盘。
        """
        if source_id == target_id:
            raise ValueError("不能和自己建立关联")
        a = self.get_node(source_id)
        b = self.get_node(target_id)
        if a is None or b is None:
            raise ValueError("关联端点不存在")

        a2, b2 = dict(a), dict(b)
        if linked:
            a2["relations"] = list(dict.fromkeys([*(a2.get("relations") or []), target_id]))
            b2["relations"] = list(dict.fromkeys([*(b2.get("relations") or []), source_id]))
            if style in ("solid", "dashed"):
                owner, peer = (a2, b2) if a2["id"] < b2["id"] else (b2, a2)
                owner["linkStyles"] = {
                    **_clean_link_styles(owner.get("linkStyles")),
                    peer["id"]: style,
                }
                other = b2 if owner is a2 else a2
                other["linkStyles"] = {
                    k: v
                    for k, v in _clean_link_styles(other.get("linkStyles")).items()
                    if k != owner["id"]
                }
        else:
            a2["relations"] = [r for r in (a2.get("relations") or []) if r != target_id]
            b2["relations"] = [r for r in (b2.get("relations") or []) if r != source_id]
            for node, peer in ((a2, b2["id"]), (b2, a2["id"])):
                node["linkStyles"] = {
                    k: v
                    for k, v in _clean_link_styles(node.get("linkStyles")).items()
                    if k != peer
                }

        candidate = [
            a2 if n["id"] == a2["id"] else b2 if n["id"] == b2["id"] else n
            for n in self.nodes
        ]
        self._validate_node(a2, all_nodes=candidate)
        self._validate_node(b2, all_nodes=candidate)
        self._commit_nodes(candidate)
        log.info("relation %s: %s <-> %s", "link" if linked else "unlink", source_id, target_id)
        return a2, b2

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
        if "notes" in updated:
            updated["notes"] = (updated.get("notes") or "").rstrip()
        if "linkStyles" in updated:
            updated["linkStyles"] = _clean_link_styles(updated.get("linkStyles"))

        candidate = [updated if n["id"] == node_id else n for n in self.nodes]
        self._validate_node(updated, all_nodes=candidate)
        self._commit_nodes(candidate)
        log.info("node updated: %s", node_id)
        return updated

    def delete_node(self, node_id: str) -> bool:
        node = self.get_node(node_id)
        if node is None:
            return False
        # 子节点提升一级：删除中间节点时保留原有层级，而不是一律打回根节点。
        fallback_parent = node.get("parentId")
        if fallback_parent and self.get_node(fallback_parent) is None:
            fallback_parent = None
        candidate = []
        for n in self.nodes:
            if n["id"] == node_id:
                continue
            item = dict(n)
            if item.get("parentId") == node_id:
                item["parentId"] = fallback_parent
            item["relations"] = [r for r in item.get("relations", []) if r != node_id]
            item["linkStyles"] = {
                k: v
                for k, v in _clean_link_styles(item.get("linkStyles")).items()
                if k != node_id
            }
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
            "notes": "",
            "linkStyles": {},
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
                    "notes": (n.get("notes", "") if isinstance(n.get("notes"), str) else "").rstrip(),
                    "linkStyles": _clean_link_styles(n.get("linkStyles")),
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
