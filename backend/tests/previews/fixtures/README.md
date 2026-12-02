# minimal.docx

A hand-built minimal WordprocessingML document used by `backend/tests/previews/convert.test.ts`.
The test only needs a package LibreOffice accepts and converts to PDF.

Created once from a temporary directory holding these three files:

```text
[Content_Types].xml
_rels/.rels
word/document.xml
```

with this command (Python's `python3 -m zipfile -c` flattens paths, so the snippet writes
the archive and keeps the relative names):

```sh
python3 - target.docx <<'PY'
import sys, zipfile
target = sys.argv[1]
with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as archive:
    for name in ["[Content_Types].xml", "_rels/.rels", "word/document.xml"]:
        archive.write(name, name)
PY
```

`word/document.xml` contains one paragraph: `Hello from OpenCode Desk.`
