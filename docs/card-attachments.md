# Private card and comment files (TL-219)

Open a saved card and use **Attachments**. Uploading here saves the file to the card immediately. To attach a file to a comment, type the comment, choose a file beside it, then press **Add**. That pair is saved as one transaction. A failed upload leaves no empty or partially posted comment.

The filename downloads the original. Expand **Preview or play** for detected JPEG, PNG, GIF, WebP, MP3 (ID3), Ogg audio, PCM WAV, MP4 or WebM. Playback depends on browser codec support. PDF, Office and OpenDocument files, plain text, Markdown, CSV, JSON, logs and ZIP archives are downloads only. Active/executable file types, including SVG and HTML, are not accepted. No network URL import or public file links.

## Storage and access

* One file per upload, max 8 MiB. Combined card and comment files: at most 32 files and 64 MiB per card; new uploads also check 256 MiB per board including archived cards. The authenticated uploader is limited to 30 attempts per minute. After reaching a limit, review retained data with the board owner.
* Bytes are stored in the existing PostgreSQL database (included in its backups). No service filesystem, extra volume, external storage account or provider credentials required. Include this storage in capacity planning.
* All file reads and writes use the existing authenticated board ACL. Bearer access additionally requires the agent's current board grant, and uploads require write access. The public share view never includes or serves files. Changing boards or revoking membership changes download access even for old private URLs.
* Archiving retains the bytes; restore the card to see them. Permanently deleting a card deletes its files.

## Web API

* GET /api/cards/{id}/attachments: file metadata, optionally including comment_id.
* POST /api/cards/{id}/attachments: multipart/form-data with a single file part named file, optionally a comment part with nonblank UTF-8 text (max 4096 UTF-16 units). A user cannot attach to another user's comment. Returns 201 and the file metadata.
* GET /api/cards/{id}/attachments/{fileID}: authenticated download. Add ?preview=1 for the safe inline media types only. Supports HTTP byte ranges. Unknown/unsafe previews never fall back to inline HTML.

## Agent API for Android

Send `Authorization: Bearer …` on each request. Use a fresh `Idempotency-Key` (8–128 letters, digits, dots, colons, hyphens or underscores) for each POST. Retry with the same key and unchanged file name, bytes, and text/JSON. A successful replay sends `Idempotency-Replayed: true` and does not create a second file, card or comment. A reused key with different content returns 409. The grant and current resource are checked again before returning data.

* `GET /api/v1/cards/{id}/attachments` lists `id`, `card_id`, `name`, `type`, `size` and `comment_id` when attached to a comment. Drafts are not listed.
* `GET /api/v1/cards/{id}/attachments/{fileID}` downloads bytes. `?preview=1` allows inline responses for verified media only. Documents remain downloads. Do not send bearer credentials in links or query parameters.
* `POST /api/v1/cards/{id}/attachments` accepts one multipart `file` and an optional UTF-8 `comment` part. The comment (from the agent) and file are atomic. Returns 201 with the file metadata.
* `POST /api/v1/cards/{id}/attachment-drafts` accepts a file without a comment. Returns 201 with metadata for a draft that expires after 30 minutes. Drafts are scoped to this exact key even if another key has the same owner.
* `POST /api/v1/cards/{id}/attachment-drafts/{fileID}/commit` takes `{"body":"Comment text"}` and returns 201 with `{"comment_id":…}`. Adds the agent's comment and publishes the file atomically. `DELETE /api/v1/cards/{id}/attachment-drafts/{fileID}` discards that key's draft (204, no idempotency key required); it cannot discard a published file or another key's draft.
* `POST /api/v1/lists/{id}/cards/with-attachment` accepts multipart `file` and `card` (JSON card fields, including `description_is_md`). Returns 201 with the created card; no card or assignment survives an unsuccessful upload. Parent, if supplied, must be in the same list.

## Verification

Run go test ./... with TRELLOLITE_TEST_PORT set to an isolated localhost PostgreSQL database (not a production database). To include the real-browser upload/decode/playback test, also set TRELLOLITE_ATTACHMENT_BROWSER=1 and make Playwright plus Chromium available to Node (CHROMIUM_BIN may specify a browser executable). The fixture uses a generated session and disposable PostgreSQL schema.
