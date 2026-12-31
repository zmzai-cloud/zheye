# Code signing policy

**Windows release 0.5.1 is unsigned.** The [release page](https://github.com/zmzai-cloud/zheye/releases/tag/v0.5.1) includes a SHA-256 checksum list. It can be used to check a download against the published bytes. A checksum alone cannot verify a publisher.

Zheye (折页) is seeking free Windows signing through the SignPath Foundation. Approval has not been granted. The existing Windows downloads remain unsigned.

## Scope and responsibilities

The proposed policy applies only to the Windows application and its NSIS installer built from [Zheye's public source](https://github.com/zmzai-cloud/zheye) by the [Windows build workflow](https://github.com/zmzai-cloud/zheye/blob/main/.github/workflows/windows.yml).

| Role | Responsible maintainer | Checks before signing |
| --- | --- | --- |
| Committer | [@Ulanxx](https://github.com/Ulanxx) | Identify the release commit and review changes to the source and build scripts. |
| Reviewer | [@Ulanxx](https://github.com/Ulanxx) | Review outside contributions before merging. |
| Signing approver | [@Ulanxx](https://github.com/Ulanxx) | Verify the source revision, CI run, product, version and artifacts. Manually approve each signing request. |

The roles are held by one maintainer. Access to GitHub and SignPath for signing requires multi-factor authentication. Unrelated projects, third-party binaries and files supplied by users are outside the scope of this policy.

For future releases accepted into the program, the attribution will be “Free code signing provided by [SignPath.io](https://about.signpath.io/), certificate by [SignPath Foundation](https://signpath.org/)”. The release notes will identify signed files. Check the digital signature in Windows file properties before installing a release marked as signed.

Read the [desktop privacy policy](PRIVACY.md) for information about optional network services. See [security reporting](SECURITY.md) to report a suspected issue privately.
