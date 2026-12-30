"""Run the Linux release steps offline with Bash, PyYAML and a fake gh."""

import hashlib
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

import yaml


workflow = Path(__file__).resolve().parents[1] / ".github/workflows/linux.yml"
jobs = yaml.load(workflow.read_text(), Loader=yaml.BaseLoader)["jobs"]
release = jobs["release-asset"]
version = "1.2.3"
name = f"Zheye-{version}-Linux-x86_64.AppImage"
payload = b"test AppImage\n"
digest = hashlib.sha256(payload).hexdigest()


class LinuxRelease(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        # Keep the real gh, Git configuration and credentials out of the test.
        for tool in ("sha256sum", "cmp"):
            (self.root / tool).symlink_to(shutil.which(tool))
        gh = self.root / "gh"
        gh.write_text('#!/bin/bash\nprintf "%s\\n" "$@" >> "$HOME/gh.log"\nexit "$GH_EXIT"\n')
        gh.chmod(0o755)
        self.log = self.root / "gh.log"
        self.image = self.root / "linux-artifacts" / name
        self.image.parent.mkdir()
        self.image.write_bytes(payload)
        self.sidecar = self.image.with_suffix(".AppImage.sha256")
        self.sidecar.write_text(f"{digest}  {name}\n")

    def publish(self, tag=f"v{version}", gh_exit=0, build_digest=digest):
        env = {
            "HOME": str(self.root),
            "PATH": str(self.root),
            "GH_EXIT": str(gh_exit),
            "GITHUB_REPOSITORY": "zmzai-cloud/zheye",
            "GITHUB_OUTPUT": str(self.root / "output"),
        }
        values = {
            "${{ github.event.release.tag_name }}": tag,
            "${{ needs.package.outputs.version }}": version,
            "${{ needs.package.outputs.sha256 }}": build_digest,
            "${{ github.token }}": "offline",
        }
        for step in release["steps"]:
            if "run" not in step:
                continue
            inputs = {key: values[value] for key, value in step["env"].items()}
            result = subprocess.run(
                ["/bin/bash", "-eo", "pipefail", "-c", step["run"]], cwd=self.root,
                env={**env, **inputs}, capture_output=True, text=True,
            )
            if result.returncode:
                break
            if "id" in step:
                for line in (self.root / "output").read_text().splitlines():
                    key, value = line.split("=", 1)
                    values["${{ steps." + step["id"] + ".outputs." + key + " }}"] = value
        return result

    def test_only_verified_pair_goes_to_the_release(self):
        self.assertEqual(release["needs"], ["package", "smoke"])
        self.assertEqual(release["if"], "github.event_name == 'release' && github.repository == 'zmzai-cloud/zheye'")
        result = self.publish()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.log.read_text().splitlines(), [
            "release", "upload", f"v{version}", "--repo", "zmzai-cloud/zheye",
            f"linux-artifacts/{name}", f"linux-artifacts/{name}.sha256", "--clobber",
        ])

    def test_upload_failure_propagates(self):
        self.assertEqual(self.publish(gh_exit=7).returncode, 7)

    def rejected(self, **kwargs):
        self.assertNotEqual(self.publish(**kwargs).returncode, 0)
        self.assertFalse(self.log.exists(), "gh ran before validation succeeded")

    def test_wrong_tag(self):
        self.rejected(tag="v1.2.4")

    def test_wrong_filename_or_extra_file(self):
        other = self.image.rename(self.image.parent / "Zheye-1.2.4-Linux-x86_64.AppImage")
        self.rejected()
        self.image.write_bytes(payload)
        self.rejected()
        other.rename(self.image.parent / ".hidden")
        self.rejected()

    def test_symlinks_even_with_matching_content(self):
        for path in (self.image, self.sidecar):
            target = path.rename(self.root / path.name)
            path.symlink_to(target)
            self.rejected()
            path.unlink()
            target.rename(path)

    def test_empty_image_even_with_matching_digest(self):
        self.image.write_bytes(b"")
        empty = hashlib.sha256(b"").hexdigest()
        self.sidecar.write_text(f"{empty}  {name}\n")
        self.rejected(build_digest=empty)

    def test_missing_or_invalid_checksum(self):
        self.sidecar.unlink()
        self.rejected()
        for content in ("", f"{'0' * 64}  {name}\n", f"{digest}  other.AppImage\n", f"{digest}  {name}\n" * 2):
            with self.subTest(content=content):
                self.sidecar.write_text(content)
                self.rejected()

    def test_replaced_image_even_with_matching_sidecar(self):
        self.image.write_bytes(b"changed")
        self.rejected()
        other = hashlib.sha256(self.image.read_bytes()).hexdigest()
        self.sidecar.write_text(f"{other}  {name}\n")
        self.rejected()


if __name__ == "__main__":
    unittest.main()
