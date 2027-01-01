import time
from base64 import b64encode
from datetime import datetime
from hashlib import sha512
from http import HTTPStatus
from urllib.parse import quote

import requests
from pydantic import BaseModel, Field

from .proc import console

NPM_REGISTRY = "https://registry.npmjs.org"
RESERVED_PREFIX = "0.0.0-"
PLACEHOLDER_PREFIX = f"{RESERVED_PREFIX}placeholder."
PLACEHOLDER_TAG = "placeholder"


class TrustedPublisher(BaseModel):
    id: str


class NpmUser(BaseModel):
    name: str
    trusted_publisher: TrustedPublisher | None = Field(default=None, alias="trustedPublisher")


class Provenance(BaseModel):
    predicate_type: str = Field(alias="predicateType")


class Attestations(BaseModel):
    provenance: Provenance | None = None


class Dist(BaseModel):
    tarball: str
    integrity: str | None = None
    attestations: Attestations | None = None


class PublishedVersion(BaseModel):
    version: str
    dist: Dist
    npm_user: NpmUser | None = Field(default=None, alias="_npmUser")


class Packument(BaseModel):
    """registry 完整文档里发布流程关心的字段。"""

    name: str
    dist_tags: dict[str, str] = Field(alias="dist-tags")
    versions: dict[str, PublishedVersion]
    time: dict[str, datetime]


def registry_client() -> requests.Session:
    return requests.Session()


def fetch_packument(client: requests.Session, name: str) -> Packument | None:
    """读取包的完整文档；registry 还不认识这个包时返回 None。

    registry 的 CDN 会把包文档缓存几分钟且不理会 no-cache 请求头，
    带一个一次性的查询参数才能读到最新内容。
    """
    response = client.get(
        f"{NPM_REGISTRY}/{quote(name, safe='@')}", params={"t": time.time_ns()}, timeout=30
    )
    if response.status_code == HTTPStatus.NOT_FOUND:
        return None
    if not response.ok:
        raise RuntimeError(f"GET {response.url} failed with {response.status_code}")
    return Packument.model_validate_json(response.content)


def is_release(version: str) -> bool:
    """0.0.0 的预发布号只用于占位：本流程的占位版本，以及 npm 处理新包时留下的 `0.0.0-stage`。"""
    return not version.startswith(RESERVED_PREFIX)


def is_placeholder(version: str) -> bool:
    return version.startswith(PLACEHOLDER_PREFIX)


def placeholder_versions(packument: Packument | None) -> list[str]:
    versions = packument.versions if packument is not None else {}
    return sorted(
        (version for version in versions if is_placeholder(version)),
        key=lambda version: int(version.removeprefix(PLACEHOLDER_PREFIX)),
    )


def released_versions(packument: Packument | None) -> list[str]:
    versions = packument.versions if packument is not None else {}
    return [version for version in versions if is_release(version)]


def next_placeholder(packument: Packument | None) -> str:
    taken = [int(v.removeprefix(PLACEHOLDER_PREFIX)) for v in placeholder_versions(packument)]
    return f"{PLACEHOLDER_PREFIX}{max(taken, default=-1) + 1}"


def newest_version(packument: Packument) -> PublishedVersion:
    """按发布时间最新的一版，不论 dist-tag 指向哪里。"""
    return packument.versions[max(packument.versions, key=lambda version: packument.time[version])]


def is_trusted(published: PublishedVersion) -> bool:
    """这一版是否经 npm trusted publishing 发布且带 provenance。"""
    attestations = published.dist.attestations
    return (
        published.npm_user is not None
        and published.npm_user.trusted_publisher is not None
        and attestations is not None
        and attestations.provenance is not None
    )


def _tarball_ready(client: requests.Session, dist: Dist) -> bool:
    """按插件索引使用的地址下载完整压缩包。npm 可能先公布版本，稍后才提供文件。"""
    url = dist.tarball
    if not url.startswith(f"{NPM_REGISTRY}/"):
        raise RuntimeError(f"Unexpected npm tarball URL: {url}")
    response = client.get(url, timeout=30, allow_redirects=False)
    if response.status_code == HTTPStatus.NOT_FOUND:
        return False
    if response.status_code != HTTPStatus.OK:
        raise RuntimeError(f"GET {url} failed with {response.status_code}")
    if not response.content:
        raise RuntimeError(f"Empty npm tarball at {url}")
    if dist.integrity is not None:
        actual = "sha512-" + b64encode(sha512(response.content).digest()).decode()
        if actual != dist.integrity:
            raise RuntimeError(f"Tarball integrity mismatch at {url}")
    return True


def wait_for_version(
    client: requests.Session,
    name: str,
    version: str,
    *,
    require_tarball: bool = True,
    timeout: float = 600,
    interval: float = 10,
) -> PublishedVersion:
    """版本记录与压缩包共用一次等待时限。占位发布只需读取版本的来源信息。"""
    deadline = time.monotonic() + timeout
    published = None
    while True:
        if published is None:
            packument = fetch_packument(client, name)
            if packument is not None:
                published = packument.versions.get(version)
        if published is None:
            pending = f"version missing from {NPM_REGISTRY}"
        else:
            if not require_tarball or _tarball_ready(client, published.dist):
                return published
            pending = f"tarball {published.dist.tarball} returned HTTP 404"
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise RuntimeError(
                f"Timed out after {timeout}s waiting for {name}@{version}: {pending}"
            )
        console.print(f"Waiting for {name}@{version}: {pending}", style="dim")
        time.sleep(min(interval, remaining))
