"""In-memory knowledge store with atomic JSON persistence.

Phase 1 note: this is the interim data layer. The seed JSON under data/
is NOT the authoritative source of truth — Phase 2 migrates to Markdown
(权威源) + SQLite (可重建索引), at which point this store is replaced.
"""
import copy
import json
import threading
import uuid
from typing import List, Optional

from .config import DOMAINS_FILE, NODES_FILE, QUEUE_FILE


def _new_id(prefix: str) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:12]}"


class Store:
    def __init__(self) -> None:
        self.domains: List[dict] = []
        self.nodes: List[dict] = []
        self.queue: List[dict] = []
        self._pristine_nodes: List[dict] = []
        self._pristine_queue: List[dict] = []
        self._lock = threading.Lock()
        self._load()

    # --- persistence ------------------------------------------------------
    def _load(self) -> None:
        self.domains = self._read_json(DOMAINS_FILE, [])
        self.nodes = self._read_json(NODES_FILE, [])
        self.queue = self._read_json(QUEUE_FILE, [])
        self._pristine_nodes = copy.deepcopy(self.nodes)
        self._pristine_queue = copy.deepcopy(self.queue)

    def reset(self) -> None:
        """Restore the pristine seed snapshot and persist it back to disk."""
        with self._lock:
            self.nodes = copy.deepcopy(self._pristine_nodes)
            self.queue = copy.deepcopy(self._pristine_queue)
            self._persist_nodes()
            self._persist_queue()

    @staticmethod
    def _read_json(path, default):
        if path.exists():
            try:
                return json.loads(path.read_text(encoding="utf-8"))
            except (json.JSONDecodeError, OSError):
                return default
        return default

    @staticmethod
    def _atomic_write(path, data) -> None:
        tmp = path.with_suffix(path.suffix + ".tmp")
        tmp.write_text(
            json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        tmp.replace(path)

    def _persist_nodes(self) -> None:
        self._atomic_write(NODES_FILE, self.nodes)

    def _persist_queue(self) -> None:
        self._atomic_write(QUEUE_FILE, self.queue)

    # --- domains ----------------------------------------------------------
    def get_domains(self) -> List[dict]:
        return list(self.domains)

    def domain_exists(self, domain_id: str) -> bool:
        return any(d["id"] == domain_id for d in self.domains)

    # --- nodes ------------------------------------------------------------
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
            self._persist_nodes()
        return node

    def update_node(self, node_id: str, patch: dict) -> Optional[dict]:
        node = self.get_node(node_id)
        if node is None:
            return None
        for key in ("title", "englishName", "domainId", "parentId", "stage",
                    "tags", "relations", "content"):
            if key in patch and patch[key] is not None:
                node[key] = patch[key]
        with self._lock:
            self._persist_nodes()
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
            self._persist_nodes()
        return True

    # --- queue ------------------------------------------------------------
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
            self._persist_queue()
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
            self._persist_queue()
        return node

    def reject_queue_item(self, item_id: str) -> bool:
        with self._lock:
            before = len(self.queue)
            self.queue = [q for q in self.queue if q["id"] != item_id]
            if len(self.queue) == before:
                return False
            self._persist_queue()
        return True
