from __future__ import annotations

import asyncio
import functools
import logging
import pickle
import threading
import weakref
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from concurrent.futures.process import BrokenProcessPool
from contextlib import asynccontextmanager, contextmanager
from typing import Any, AsyncIterator, Callable, Iterator, TypeVar

from app import config
from app.core.errors import AppError

logger = logging.getLogger(__name__)

T = TypeVar("T")

_loop_states: "weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, dict[str, Any]]" = (
    weakref.WeakKeyDictionary()
)
_executor_lock = threading.Lock()
_thread_pools: dict[str, ThreadPoolExecutor] = {}
_process_pool: ProcessPoolExecutor | None = None
_process_pool_lock = threading.Lock()
# --- Synchronous pipeline slots -------------------------------------------------
# The async slots above only govern the async (primary) endpoints. The legacy
# sync pipeline (/process, used by account jobs and the workbench) runs in
# plain threads and previously bypassed every limit, so OCR/inpaint could run
# as many-at-once as there were worker threads. These threading semaphores
# enforce the same configured limits for sync callers. Keyed by (name, limit)
# so a changed limit gets a fresh semaphore instead of a stale-sized one.
_sync_slots: dict[tuple[str, int], threading.BoundedSemaphore] = {}
_sync_slots_lock = threading.Lock()
# --- Globally bounded translation-job pool --------------------------------------
# Replaces per-job daemon threads: one shared pool with
# JOB_MAX_CONCURRENT_JOBS workers runs every job; submissions beyond that
# wait in the pool queue (job ids are tiny, so the queue itself is cheap).
_job_pool: ThreadPoolExecutor | None = None
_job_pool_lock = threading.Lock()
_job_inflight: set[str] = set()


def _loop_state() -> dict[str, Any]:
    loop = asyncio.get_running_loop()
    state = _loop_states.get(loop)
    if state is None:
        state = {"semaphores": {}, "active": {}, "queued": {}}
        _loop_states[loop] = state
    return state


def _semaphore(name: str, limit: int) -> asyncio.Semaphore:
    state = _loop_state()
    semaphores = state["semaphores"]
    limit = max(1, int(limit))
    if name not in semaphores:
        semaphores[name] = asyncio.Semaphore(limit)
    return semaphores[name]


@asynccontextmanager
async def _slot(name: str, limit: int) -> AsyncIterator[None]:
    state = _loop_state()
    semaphore = _semaphore(name, limit)
    state["queued"][name] = state["queued"].get(name, 0) + 1
    try:
        try:
            await asyncio.wait_for(
                semaphore.acquire(),
                timeout=max(0.1, config.REQUEST_QUEUE_TIMEOUT_SECONDS),
            )
        except asyncio.TimeoutError as exc:
            raise AppError(
                503,
                "server_busy",
                "The server is busy processing other images. Please retry shortly.",
                details={"queue": name, "limit": limit},
            ) from exc
    finally:
        state["queued"][name] = max(0, state["queued"].get(name, 1) - 1)
    state["active"][name] = state["active"].get(name, 0) + 1
    try:
        yield
    finally:
        state["active"][name] = max(0, state["active"].get(name, 1) - 1)
        semaphore.release()


def _thread_pool(name: str, workers: int) -> ThreadPoolExecutor:
    with _executor_lock:
        pool = _thread_pools.get(name)
        if pool is None:
            pool = ThreadPoolExecutor(
                max_workers=max(1, int(workers)), thread_name_prefix=name
            )
            _thread_pools[name] = pool
        return pool


def _get_process_pool() -> ProcessPoolExecutor | None:
    global _process_pool
    workers = int(config.INPAINT_PROCESS_WORKERS)
    if workers <= 0:
        return None
    with _process_pool_lock:
        if _process_pool is None:
            try:
                _process_pool = ProcessPoolExecutor(max_workers=workers)
            except (OSError, ValueError) as exc:
                logger.warning(
                    "Could not start the inpainting process pool; falling back to threads: %s",
                    exc,
                )
                return None
        return _process_pool


async def _run(
    pool: Any,
    func: Callable[..., T],
    args: tuple[Any, ...],
    kwargs: dict[str, Any],
    *,
    timeout: float,
    stage: str,
) -> T:
    loop = asyncio.get_running_loop()
    future = loop.run_in_executor(pool, functools.partial(func, *args, **kwargs))
    try:
        return await asyncio.wait_for(future, timeout=max(0.1, timeout))
    except asyncio.TimeoutError as exc:
        future.cancel()
        raise AppError(
            504,
            "processing_timeout",
            f"{stage} exceeded the configured time limit.",
            details={"stage": stage, "timeout_seconds": timeout},
        ) from exc


@asynccontextmanager
async def request_slot() -> AsyncIterator[None]:
    async with _slot("requests", config.MAX_CONCURRENT_REQUESTS):
        yield


async def run_io(
    func: Callable[..., T],
    *args: Any,
    timeout: float = 30.0,
    **kwargs: Any,
) -> T:
    async with _slot("io", config.IO_MAX_THREADS):
        return await _run(
            _thread_pool("io", config.IO_MAX_THREADS),
            func,
            args,
            kwargs,
            timeout=timeout,
            stage="image I/O",
        )


async def run_ocr(func: Callable[..., T], *args: Any) -> T:
    async with _slot("ocr", config.OCR_MAX_CONCURRENCY):
        return await _run(
            _thread_pool("ocr", config.OCR_MAX_CONCURRENCY),
            func,
            args,
            {},
            timeout=config.OCR_TIMEOUT_SECONDS,
            stage="OCR",
        )


async def run_translation(func: Callable[..., T], *args: Any) -> T:
    async with _slot("translation", config.TRANSLATION_MAX_CONCURRENCY):
        return await _run(
            _thread_pool("translation", config.TRANSLATION_MAX_CONCURRENCY),
            func,
            args,
            {},
            timeout=config.TRANSLATION_TIMEOUT_SECONDS,
            stage="translation",
        )


async def run_inpaint(func: Callable[..., T], *args: Any) -> T:
    async with _slot("inpaint", config.INPAINT_MAX_CONCURRENCY):
        process_pool = _get_process_pool()
        if process_pool is not None:
            try:
                return await _run(
                    process_pool,
                    func,
                    args,
                    {},
                    timeout=config.INPAINT_TIMEOUT_SECONDS,
                    stage="text removal",
                )
            except (BrokenProcessPool, OSError, pickle.PicklingError) as exc:
                logger.warning(
                    "Process-pool text removal unavailable; falling back to a thread pool: %s",
                    exc,
                )
        return await _run(
            _thread_pool("inpaint_fallback", config.INPAINT_MAX_CONCURRENCY),
            func,
            args,
            {},
            timeout=config.INPAINT_TIMEOUT_SECONDS,
            stage="text removal",
        )


@contextmanager
def sync_slot(name: str, limit: int) -> Iterator[None]:
    """Blocks a sync worker thread until a slot under `limit` is free."""
    limit = max(1, int(limit))
    key = (name, limit)
    with _sync_slots_lock:
        semaphore = _sync_slots.get(key)
        if semaphore is None:
            semaphore = threading.BoundedSemaphore(limit)
            _sync_slots[key] = semaphore
    semaphore.acquire()
    try:
        yield
    finally:
        semaphore.release()


@contextmanager
def ocr_sync_slot() -> Iterator[None]:
    with sync_slot("ocr", config.OCR_MAX_CONCURRENCY):
        yield


@contextmanager
def inpaint_sync_slot() -> Iterator[None]:
    with sync_slot("inpaint", config.INPAINT_MAX_CONCURRENCY):
        yield


def _get_job_pool() -> ThreadPoolExecutor:
    global _job_pool
    with _job_pool_lock:
        if _job_pool is None:
            _job_pool = ThreadPoolExecutor(
                max_workers=max(1, int(config.JOB_MAX_CONCURRENT_JOBS)),
                thread_name_prefix="koma-jobs",
            )
        return _job_pool


def submit_job(job_id: str, func: Callable[[str], Any]) -> bool:
    """Run `func(job_id)` on the shared bounded job pool.

    Returns False (and queues nothing) if this job is already submitted or
    running — this is what makes a duplicate submission (e.g. an idempotency
    race that resolved to the same job id) unable to execute the job twice.
    """
    with _job_pool_lock:
        if job_id in _job_inflight:
            return False
        _job_inflight.add(job_id)
    pool = _get_job_pool()

    def _wrapper() -> None:
        try:
            func(job_id)
        except Exception:  # noqa: BLE001 - logged; a failed job must not kill the worker
            logger.exception("Job worker failed", extra={"job_id": job_id})
        finally:
            with _job_pool_lock:
                _job_inflight.discard(job_id)

    pool.submit(_wrapper)
    return True


def job_queue_status() -> dict[str, Any]:
    with _job_pool_lock:
        inflight = len(_job_inflight)
    return {
        "max_concurrent_jobs": config.JOB_MAX_CONCURRENT_JOBS,
        "inflight_jobs": inflight,
    }


def concurrency_status() -> dict[str, Any]:
    try:
        state = _loop_states.get(asyncio.get_running_loop())
    except RuntimeError:
        state = None
    active = dict(state["active"]) if state else {}
    queued = dict(state["queued"]) if state else {}
    return {
        "max_concurrent_requests": config.MAX_CONCURRENT_REQUESTS,
        "active": active,
        "queued": queued,
        "jobs": job_queue_status(),
        "limits": {
            "ocr": config.OCR_MAX_CONCURRENCY,
            "inpaint": config.INPAINT_MAX_CONCURRENCY,
            "inpaint_process_workers": config.INPAINT_PROCESS_WORKERS,
            "translation": config.TRANSLATION_MAX_CONCURRENCY,
            "io": config.IO_MAX_THREADS,
            "jobs": config.JOB_MAX_CONCURRENT_JOBS,
            "job_images": config.JOB_IMAGE_CONCURRENCY,
        },
    }


def shutdown() -> None:
    global _process_pool, _job_pool
    with _job_pool_lock:
        if _job_pool is not None:
            logger.info("Shutting down translation job pool (%d inflight)", len(_job_inflight))
            _job_pool.shutdown(wait=False, cancel_futures=True)
            _job_pool = None
        _job_inflight.clear()
    with _executor_lock:
        for name, pool in _thread_pools.items():
            logger.info("Shutting down %s thread pool", name)
            pool.shutdown(wait=False, cancel_futures=True)
        _thread_pools.clear()
    with _process_pool_lock:
        if _process_pool is not None:
            logger.info("Shutting down inpainting process pool")
            _process_pool.shutdown(wait=False, cancel_futures=True)
            _process_pool = None
