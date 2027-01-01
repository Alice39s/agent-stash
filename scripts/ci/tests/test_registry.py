import json
from base64 import b64encode
from collections.abc import Iterator
from functools import partial
from hashlib import sha512
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

import pytest
import requests

from agent_stash_ci import registry

FIXTURE = Path(__file__).parent / "fixtures" / "packument.json"


@pytest.fixture
def packument() -> registry.Packument:
    return registry.Packument.model_validate_json(FIXTURE.read_bytes())


def test_placeholders_and_releases_are_told_apart(packument: registry.Packument) -> None:
    assert registry.placeholder_versions(packument) == [
        "0.0.0-placeholder.0",
        "0.0.0-placeholder.1",
    ]
    assert registry.released_versions(packument) == ["0.3.0"]


def test_the_staged_publishing_version_is_not_a_release() -> None:
    assert not registry.is_release("0.0.0-stage")
    assert not registry.is_placeholder("0.0.0-stage")
    assert registry.is_release("0.0.1")


def test_next_placeholder_follows_the_highest_index(packument: registry.Packument) -> None:
    assert registry.next_placeholder(packument) == "0.0.0-placeholder.2"


def test_an_unknown_package_starts_at_placeholder_zero() -> None:
    assert registry.next_placeholder(None) == "0.0.0-placeholder.0"
    assert registry.released_versions(None) == []


def test_trusted_publishing_needs_a_trusted_publisher_and_provenance(
    packument: registry.Packument,
) -> None:
    assert not registry.is_trusted(packument.versions["0.0.0-placeholder.0"])
    assert registry.is_trusted(packument.versions["0.0.0-placeholder.1"])


def test_newest_version_follows_publish_time(packument: registry.Packument) -> None:
    assert registry.newest_version(packument).version == "0.3.0"


@pytest.fixture
def tarball(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Path]:
    """在同一个 HTTP 站点上分别提供版本记录和压缩包。"""
    handler = partial(SimpleHTTPRequestHandler, directory=tmp_path)
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        origin = f"http://127.0.0.1:{server.server_port}"
        monkeypatch.setattr(registry, "NPM_REGISTRY", origin)
        metadata = json.loads(FIXTURE.read_bytes())
        dist = metadata["versions"]["0.3.0"]["dist"]
        dist["tarball"] = f"{origin}/release.tgz"
        dist["integrity"] = "sha512-" + b64encode(sha512(b"archive").digest()).decode()
        package = tmp_path / "@agent-stash" / "example"
        package.parent.mkdir()
        package.write_text(json.dumps(metadata))
        thread = Thread(target=server.serve_forever, args=(0.01,))
        thread.start()
        try:
            yield tmp_path / "release.tgz"
        finally:
            server.shutdown()
            thread.join()


def test_wait_retries_the_tarball_after_the_version_appears(tarball: Path) -> None:
    statuses = []

    def publish(response: requests.Response, **kwargs: object) -> None:
        if response.url.endswith("/release.tgz"):
            statuses.append(response.status_code)
            if response.status_code == 404:
                tarball.write_bytes(b"archive")

    with registry.registry_client() as client:
        client.hooks["response"].append(publish)
        result = registry.wait_for_version(
            client, "@agent-stash/example", "0.3.0", interval=0, timeout=2
        )
    assert statuses == [404, 200]
    assert result.version == "0.3.0"


def test_wait_reports_a_missing_tarball_at_the_deadline(tarball: Path) -> None:
    with (
        registry.registry_client() as client,
        pytest.raises(RuntimeError, match=r"@agent-stash/example@0\.3\.0.*release\.tgz.*404"),
    ):
        registry.wait_for_version(client, "@agent-stash/example", "0.3.0", timeout=0)


def test_wait_rejects_an_incomplete_download(tarball: Path) -> None:
    tarball.write_bytes(b"arc")
    with registry.registry_client() as client, pytest.raises(RuntimeError, match="integrity"):
        registry.wait_for_version(client, "@agent-stash/example", "0.3.0", timeout=0)


def test_wait_rejects_an_empty_http_200(tarball: Path) -> None:
    tarball.touch()
    with (
        registry.registry_client() as client,
        pytest.raises(RuntimeError, match="Empty npm tarball"),
    ):
        registry.wait_for_version(client, "@agent-stash/example", "0.3.0", timeout=0)


def test_wait_reports_a_missing_version_separately(tarball: Path) -> None:
    with registry.registry_client() as client, pytest.raises(RuntimeError, match="version missing"):
        registry.wait_for_version(client, "@agent-stash/example", "0.4.0", timeout=0)


def test_placeholder_provenance_only_needs_metadata(tarball: Path) -> None:
    with registry.registry_client() as client:
        result = registry.wait_for_version(
            client, "@agent-stash/example", "0.0.0-placeholder.1", require_tarball=False, timeout=0
        )
    assert registry.is_trusted(result)
