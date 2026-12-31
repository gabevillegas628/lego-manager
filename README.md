# Lego manager

Type LEGO set numbers and the library saves its own copy of each set's instruction PDFs, picture and details, so you can read them on a phone or computer without the paper. For personal use: the instructions belong to the LEGO Group, so keep the site behind its password.

## Run it

Needs Node 22.13 or newer. With `poppler-utils` installed as well (the Docker image has it), dragging the reader's slider shows pages instantly.

    npm install
    npm start

Open http://localhost:3000. Without a password it only answers on the same computer.

| Setting | Meaning |
| --- | --- |
| `APP_PASSWORD` | Password for the site. Required when `NODE_ENV=production`. |
| `DATA_DIR` | Where the library is kept. Default `data`, or `/data` in Docker. |
| `PORT` | Default 3000. |
| `BUCKET_NAME`, `BUCKET_ENDPOINT`, `BUCKET_REGION`, `BUCKET_ACCESS_KEY_ID`, `BUCKET_SECRET_ACCESS_KEY` | Keep the library in an S3-compatible bucket instead of `DATA_DIR`. |
| `BUCKET_PATH_STYLE` | `true` if the bucket needs path-style addresses. |

To host it, deploy the `Dockerfile`, set `APP_PASSWORD`, and either set the bucket settings or mount a persistent volume at `/data`. Without one of those, every saved booklet is lost on the next deploy. Allow roughly 75 MB a set.

## How it works

- PDFs come from LEGO's building instructions page. Theme, and any detail or picture LEGO lacks, comes from [Rebrickable's catalog](https://rebrickable.com/downloads/).
- A booklet counts as saved only when the whole PDF arrived. Sets marked **keep paper** were not found or are incomplete. You can add your own scan (PDF or photos) to those.
- Each set is a plain folder, `sets/<number>/`, with the PDFs, picture and `set.json`. "Download a backup" gives you all of them in one `.tar` file.

`npm test` runs the tests.
