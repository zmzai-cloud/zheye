# Zheye desktop privacy policy

This notice covers the open-source Zheye (折页) desktop app, including the Windows edition distributed through [GitHub Releases](https://github.com/zmzai-cloud/zheye/releases).

## Local files and controls

Writing, editing and searching local Markdown notes work without an account. Notes, imported originals, attachments, indexes and version history are stored on your computer. Protect the space directory, including hidden metadata, and any backups. Local deletion does not revoke a shared link or remove copies previously sent to other services.

## When data can leave the device

| Feature | What is sent and how to control it |
| --- | --- |
| Sign-in | ZMZAI account services handle authentication and account information when you sign in or use an authenticated session. You can sign out and continue working locally. |
| AI | When you use AI, the selected service may receive prompts, conversation context, text selections, relevant note excerpts, titles and paths. Space-wide questions can retrieve passages from multiple notes. The account service uses ZMZAI's model relay. Custom endpoints and separately installed tools use their own providers. Check the provider's privacy and retention policy before sending private material. For offline processing, use a local model configured to run entirely on your computer. |
| Memory and libraries | Cloud sync is opt-in. Sending a page to ZMZAI Memory includes the space name, relative path, title and Markdown. Shared library members may see uploaded material. Cloud searches send the query to the service. Review the destination before uploading. Library copies must be managed separately from synced pages. See the [Memory guide](docs/MEMORY.md). |
| Sharing | Creating or updating an online link sends the reviewed snapshot, including its title, rendered content, included images and selected expiry, to zheye.zmzai.cloud. Anyone with the link can view it while active. Use the sharing controls to revoke access. Expiry and revocation cannot recall copies already saved by readers. Use offline HTML export to avoid publishing a snapshot. |
| External content | Opening a note with a remote image or embedded page can contact its host, including tldraw for embedded boards. Whiteboard font fallback may contact esm.sh. These hosts can receive the requested URL, IP address and browser information. Their own privacy policies apply. To avoid these requests, use local resources or work offline. You can convert a web embed to a plain link. |

## Questions and requests

Use the maintainer contact in the [project README](README.md) for private questions or requests about information held by Zheye services. For a third-party provider, contact that provider directly. Do not post private notes, live share links, passwords or keys in public issues. For security concerns, follow the [security reporting guide](SECURITY.md).
