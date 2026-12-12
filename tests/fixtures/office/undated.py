"""The write-*.py scripts' last step: a package's bytes again with every ZIP entry dated 1980-01-01, as make-*.cjs date theirs, so a
fixture holds no clock time of the machine that wrote it. edit(name, data) returns the bytes an entry keeps."""
import io
import zipfile


def undated(blob, edit=lambda name, data: data):
    source, out = zipfile.ZipFile(io.BytesIO(blob)), io.BytesIO()
    with zipfile.ZipFile(out, "w") as z:
        for info in source.infolist():  # in their order, each compressed as it was: an EPUB's or ODF's mimetype first and stored
            data = edit(info.filename, source.read(info.filename))
            info.date_time = (1980, 1, 1, 0, 0, 0)
            z.writestr(info, data)
    return out.getvalue()
