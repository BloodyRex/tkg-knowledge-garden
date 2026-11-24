"""Data access abstraction (Repository) + JSON implementation.

This is the seam where JSON storage can later be swapped for Markdown
(Phase 2: Markdown 权威源) without rewriting the service layer or the frontend.
A MarkdownRepository only has to implement the same four methods.

Writes are atomic (tmp file + os.replace) and raise RepositoryError on failure
so the API can report a clear error instead of silently losing data.
"""
from abc import ABC, abstractmethod
import json
import os
from pathlib import Path
from typing import List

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


class JsonRepository(Repository):
    """JSON-file backed repository with atomic writes and a version marker."""

    def __init__(self, nodes_file: Path, queue_file: Path) -> None:
        self.nodes_file = nodes_file
        self.queue_file = queue_file

    def load_nodes(self) -> List[dict]:
        return self._read(self.nodes_file)

    def save_nodes(self, nodes: List[dict]) -> None:
        self._write(self.nodes_file, nodes)

    def load_queue(self) -> List[dict]:
        return self._read(self.queue_file)

    def save_queue(self, queue: List[dict]) -> None:
        self._write(self.queue_file, queue)

    # --- helpers -----------------------------------------------------------
    def _read(self, path: Path) -> List[dict]:
        if not path.exists():
            return []
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, OSError) as e:
            raise RepositoryError(f"数据文件损坏或不可读: {path} ({e})") from e
        if isinstance(data, dict) and "items" in data:
            return data["items"]
        if isinstance(data, list):
            # tolerate legacy plain-array format (auto-migrated on next write)
            return data
        raise RepositoryError(f"数据文件格式不正确: {path}")

    def _write(self, path: Path, items: List[dict]) -> None:
        payload = (
            json.dumps({"version": DATA_VERSION, "items": items}, ensure_ascii=False, indent=2)
            + "\n"
        )
        tmp = path.with_suffix(path.suffix + ".tmp")
        try:
            tmp.write_text(payload, encoding="utf-8")
            os.replace(tmp, path)  # atomic on the same filesystem
        except OSError as e:
            try:
                if tmp.exists():
                    tmp.unlink()
            except OSError:
                pass
            raise RepositoryError(f"数据保存失败: {path} ({e})") from e
