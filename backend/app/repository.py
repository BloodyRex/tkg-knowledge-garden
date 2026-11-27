"""Data access abstraction (Repository) + JSON and Markdown implementations.

This is the seam where the storage backend is swappable without rewriting the
service layer (store.py) or the frontend. Both implementations share the same
four-method interface.

- JsonRepository: JSON files (versioned). Used for the seed / as a fallback.
- MarkdownRepository: each knowledge node is one `.md` file (YAML frontmatter
  + Markdown body) — the AUTHORITATIVE source. The queue stays JSON because it
  is pending workflow state, not authoritative knowledge.

All writes are atomic (tmp file + os.replace) and raise RepositoryError on
failure so the API reports a clear error instead of silently losing data.
"""
from abc import ABC, abstractmethod
import json
import os
from pathlib import Path
from typing import List

from . import frontmatter

DATA_VERSION = 1


class RepositoryError(Exception):
    """Raised when the data store cannot be read or written."""


class Repository(ABC):
    @abstractmethod
    def load_nodes(self) -> List[dict]:
        ...

    @abstractmethod
    def save_nodes(self, nodes: List[dict]) -> None:
        ...

    @abstractmethod
    def load_queue(self) -> List[dict]:
        ...

    @abstractmethod
    def save_queue(self, queue: List[dict]) -> None:
        ...


# --- shared helpers ---------------------------------------------------------
def _atomic_write(path: Path, text: str) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    try:
        tmp.write_text(text, encoding="utf-8")
        os.replace(tmp, path)  # atomic on the same filesystem
    except OSError as e:
        try:
            if tmp.exists():
                tmp.unlink()
        except OSError:
            pass
        raise RepositoryError(f"保存失败: {path} ({e})") from e


def _read_json_items(path: Path) -> List[dict]:
    if not path.exists():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError) as e:
        raise RepositoryError(f"数据文件损坏或不可读: {path} ({e})") from e
    if isinstance(data, dict) and "items" in data:
        return data["items"]
    if isinstance(data, list):
        return data  # tolerate legacy plain-array format
    raise RepositoryError(f"数据文件格式不正确: {path}")


def _write_json_items(path: Path, items: List[dict]) -> None:
    payload = (
        json.dumps({"version": DATA_VERSION, "items": items}, ensure_ascii=False, indent=2)
        + "\n"
    )
    _atomic_write(path, payload)


class JsonRepository(Repository):
    """JSON-file backed repository with atomic writes and a version marker."""

    def __init__(self, nodes_file: Path, queue_file: Path) -> None:
        self.nodes_file = nodes_file
        self.queue_file = queue_file

    def load_nodes(self) -> List[dict]:
        return _read_json_items(self.nodes_file)

    def save_nodes(self, nodes: List[dict]) -> None:
        _write_json_items(self.nodes_file, nodes)

    def load_queue(self) -> List[dict]:
        return _read_json_items(self.queue_file)

    def save_queue(self, queue: List[dict]) -> None:
        _write_json_items(self.queue_file, queue)


class MarkdownRepository(Repository):
    """Markdown-file repository — the authoritative knowledge source.

    Each node lives in ``<dir>/<id>.md`` (filename = stable id). The YAML
    frontmatter holds all metadata; the body is the content. `save_nodes` is a
    full sync: it atomically writes every node and removes `.md` files whose id
    is no longer present (i.e. deleted nodes). The queue remains JSON.
    """

    def __init__(self, nodes_dir: Path, queue_file: Path) -> None:
        self.nodes_dir = nodes_dir
        self.queue_file = queue_file

    def load_nodes(self) -> List[dict]:
        if not self.nodes_dir.exists():
            return []
        nodes: List[dict] = []
        for f in sorted(self.nodes_dir.glob("*.md")):
            try:
                text = f.read_text(encoding="utf-8")
                node = frontmatter.parse(text)
            except ValueError as e:
                raise RepositoryError(f"Markdown 解析失败: {f.name}（{e}）") from e
            except OSError as e:
                raise RepositoryError(f"Markdown 读取失败: {f.name} ({e})") from e
            nodes.append(node)
        return nodes

    def save_nodes(self, nodes: List[dict]) -> None:
        self.nodes_dir.mkdir(parents=True, exist_ok=True)
        seen = set()
        for n in nodes:
            nid = str(n.get("id", "")).strip()
            if not nid:
                raise RepositoryError("保存失败：存在缺少 id 的词条")
            seen.add(nid)
            path = self.nodes_dir / f"{nid}.md"
            try:
                text = frontmatter.render(n)
            except Exception as e:  # noqa: BLE001 — surface any render failure
                raise RepositoryError(f"Markdown 渲染失败: {nid} ({e})") from e
            _atomic_write(path, text)
        # Remove files for nodes that were deleted from the list.
        for f in self.nodes_dir.glob("*.md"):
            if f.stem not in seen:
                try:
                    f.unlink()
                except OSError as e:
                    raise RepositoryError(f"删除 Markdown 失败: {f.name} ({e})") from e

    def load_queue(self) -> List[dict]:
        return _read_json_items(self.queue_file)

    def save_queue(self, queue: List[dict]) -> None:
        _write_json_items(self.queue_file, queue)
