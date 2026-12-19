# Private card and comment files (TL-219)

Open a saved card and use **Attachments**. Uploading here saves the file to the card immediately. To attach a file to a comment, type the comment, choose a file beside it, then press **Add**. That pair is saved as one transaction. A failed upload leaves no empty or partially posted comment.

The filename downloads the original. Expand **Preview or play** for detected JPEG, PNG, GIF, WebP, MP3 (ID3), Ogg audio, PCM WAV, MP4 or WebM. Playback depends on browser codec support. PDF, Office and OpenDocument files, plain text, Markdown, CSV, JSON, logs and ZIP archives are downloads only. Active/executable file types, including SVG and HTML, are not accepted. No network URL import or public file links.

## Storage and access

* One file per upload, max 8 MiB. Combined card and comment files: at most 32 files and 64 MiB per card; new uploads also check 256 MiB per board including archived cards. The authenticated uploader is limited to 30 attempts per minute. After reaching a limit, review retained data with the board owner.
* Bytes are stored in the existing PostgreSQL database (included in its backups). No service filesystem, extra volume, external storage account or provider credentials required. Include this storage in capacity planning.
* All file reads and writes use the existing authenticated browser board ACL. The public share view does not include file metadata or serve files. Changing boards or revoking membership changes download access even for old private URLs.
* Archiving retains the bytes; restore the card to see them. Permanently deleting a card deletes its files. These routes are part of the private web API, not the public sharing or agent API.

## Web API

* GET /api/cards/{id}/attachments: file metadata, optionally including comment_id.
* POST /api/cards/{id}/attachments: multipart/form-data with a single file part named file, optionally a comment part with nonblank UTF-8 text (max 4096 bytes). A user cannot attach to another user's comment. Returns 201 and the file metadata.
* GET /api/cards/{id}/attachments/{fileID}: authenticated download. Add ?preview=1 for the safe inline media types only. Supports HTTP byte ranges. Unknown/unsafe previews never fall back to inline HTML.

## Verification

Run go test ./... with TRELLOLITE_TEST_PORT set to an isolated localhost PostgreSQL database (not a production database). To include the real-browser upload/decode/playback test, also set TRELLOLITE_ATTACHMENT_BROWSER=1 and make Playwright plus Chromium available to Node (CHROMIUM_BIN may specify a browser executable). The fixture uses a generated session and disposable PostgreSQL schema.
