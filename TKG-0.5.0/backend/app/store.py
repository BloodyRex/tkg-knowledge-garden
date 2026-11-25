"""Knowledge service: in-memory cache + CRUD + import/export/backup.

Persistence is delegated to a Repository (JsonRepository), so the storage
backend can be swapped (e.g. Markdown in a later phase) without touching this
module or the frontend. Writes raise RepositoryError on failure — never a
silent data loss.
"""
import copy
import json
import os
import threading
import uuid
from datetime import datetime
from pathlib import Path
from typing import List, Optional

from .config import BACKUP_DIR
from .repository import Repository, RepositoryError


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

    def _read_domains(self) -> List[dict]:
        if self.domains_file.exists():
            try:
                data = json.loads(self.domains_file.read_text(encoding="utf-8"))
                if isinstance(data, list):
                    return data
            except (json.JSONDecodeError, OSError):
                pass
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
            self.nodes = copy.deepcopy(self._pristine_nodes)
            self.queue = copy.deepcopy(self._pristine_queue)
            self.repo.save_nodes(self.nodes)
            self.repo.save_queue(self.queue)

    # --- domains -----------------------------------------------------------
    def get_domains(self) -> List[dict]:
        return list(self.domains)

    def domain_exists(self, domain_id: str) -> bool:
        return any(d["id"] == domain_id for d in self.domains)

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
            "id": _new_id("n"),
            "title": data["title"],
            "englishName": data.get("englishName", ""),
            "domainId": data["domainId"],
            "parentId": data.get("parentId"),
            "stage": data.get("stage", "萌芽"),
            "tags": data.get("tags", []),
            "relations": data.get("relations", []),
            "content": data.get("content", ""),
        }
        with self._lock:
            self.nodes.append(node)
            self.repo.save_nodes(self.nodes)
        return node

    def _check_parent_cycle(self, node_id: str, parent_id: Optional[str]) -> None:
        """Reject self-parenting and descendant-parenting (both create cycles)."""
        if not parent_id:
            return
        if parent_id == node_id:
            raise ValueError("父级节点不能是自身")
        cur = parent_id
        guard = 0
        while cur and guard < 100:
            guard += 1
            if cur == node_id:
                raise ValueError("父级节点不能是自身的后代（会形成环）")
            parent = self.get_node(cur)
            cur = parent.get("parentId") if parent else None

    def update_node(self, node_id: str, patch: dict) -> Optional[dict]:
        node = self.get_node(node_id)
        if node is None:
            return None
        if "parentId" in patch:
            self._check_parent_cycle(node_id, patch["parentId"])
        for key in (
            "title",
            "englishName",
            "domainId",
            "parentId",
            "stage",
            "tags",
            "relations",
            "content",
        ):
            if key in patch and patch[key] is not None:
                node[key] = patch[key]
        with self._lock:
            self.repo.save_nodes(self.nodes)
        return node

    def delete_node(self, node_id: str) -> bool:
        node = self.get_node(node_id)
        if node is None:
            return False
        with self._lock:
            self.nodes = [n for n in self.nodes if n["id"] != node_id]
            # Promote children to roots and drop dangling relation refs.
            for n in self.nodes:
                if n.get("parentId") == node_id:
                    n["parentId"] = None
                n["relations"] = [r for r in n.get("relations", []) if r != node_id]
            self.repo.save_nodes(self.nodes)
        return True

    # --- queue -------------------------------------------------------------
    def get_queue(self) -> List[dict]:
        return list(self.queue)

    def add_queue_item(self, data: dict) -> dict:
        item = {
            "id": _new_id("q"),
            "kind": data.get("kind", "inbox"),
            "title": data["title"],
            "englishName": data.get("englishName", ""),
            "domainId": data.get("domainId", "natural-science"),
            "tags": data.get("tags", []),
            "relations": data.get("relations", []),
            "content": data.get("content", ""),
            "reason": data.get("reason", ""),
        }
        with self._lock:
            self.queue.insert(0, item)
            self.repo.save_queue(self.queue)
        return item

    def approve_queue_item(self, item_id: str) -> Optional[dict]:
        item = next((q for q in self.queue if q["id"] == item_id), None)
        if item is None:
            return None
        node = self.create_node(
            {
                "title": item["title"],
                "englishName": item.get("englishName", ""),
                "domainId": item.get("domainId", "natural-science"),
                "parentId": None,
                "stage": "萌芽",
                "tags": item.get("tags") or ["新入库"],
                "relations": item.get("relations", []),
                "content": item.get("content") or "经人工审核入库的知识词条。",
            }
        )
        with self._lock:
            self.queue = [q for q in self.queue if q["id"] != item_id]
            self.repo.save_queue(self.queue)
        return node

    def reject_queue_item(self, item_id: str) -> bool:
        with self._lock:
            before = len(self.queue)
            self.queue = [q for q in self.queue if q["id"] != item_id]
            if len(self.queue) == before:
                return False
            self.repo.save_queue(self.queue)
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

        clean_nodes = []
        for n in nodes:
            clean_nodes.append(
                {
                    "id": n["id"],
                    "title": n.get("title", ""),
                    "englishName": n.get("englishName", ""),
                    "domainId": n.get("domainId", "general"),
                    "parentId": n.get("parentId") if n.get("parentId") in ids else None,
                    "stage": n.get("stage", "萌芽"),
                    "tags": n.get("tags") if isinstance(n.get("tags"), list) else [],
                    "relations": [r for r in (n.get("relations") or []) if r in ids],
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

        # Persist first; only apply to memory on success (safe import).
        self.repo.save_nodes(clean_nodes)
        self.repo.save_queue(clean_queue)
        if isinstance(domains, list) and domains:
            with self._lock:
                self.domains = clean_domains
            self._persist_domains()
        with self._lock:
            self.nodes = clean_nodes
            self.queue = clean_queue
            self._pristine_nodes = copy.deepcopy(clean_nodes)
            self._pristine_queue = copy.deepcopy(clean_queue)
        return len(clean_nodes)

    # --- backup / restore --------------------------------------------------
    def backup(self) -> str:
        base = datetime.now().strftime("%Y%m%d-%H%M%S")
        name = base
        n = 1
        while (BACKUP_DIR / name).exists():
            n += 1
            name = f"{base}-{n}"
        target = BACKUP_DIR / name
        target.mkdir(parents=True, exist_ok=False)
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
        return name

    def list_backups(self) -> List[str]:
        if not BACKUP_DIR.exists():
            return []
        return sorted([d.name for d in BACKUP_DIR.iterdir() if d.is_dir()], reverse=True)

    def restore(self, name: str) -> bool:
        target = BACKUP_DIR / name
        nodes_file = target / "nodes.json"
        if not nodes_file.exists():
            return False
        # Safety: snapshot the current data BEFORE overwriting it (best-effort).
        try:
            self.backup()
        except (OSError, RepositoryError):
            pass
        try:
            nodes = json.loads(nodes_file.read_text(encoding="utf-8"))
            queue_file = target / "queue.json"
            queue = (
                json.loads(queue_file.read_text(encoding="utf-8"))
                if queue_file.exists()
                else []
            )
            domains_file = target / "domains.json"
            domains = (
                json.loads(domains_file.read_text(encoding="utf-8"))
                if domains_file.exists()
                else None
            )
        except (json.JSONDecodeError, OSError) as e:
            raise ValueError(f"备份数据损坏: {e}") from e
        self.import_data({"nodes": nodes, "queue": queue, "domains": domains})
        return True
