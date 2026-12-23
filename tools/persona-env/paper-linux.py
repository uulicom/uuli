"""Rasterize one invented test page. No display, user profile or network needed."""

import math
from pathlib import Path
import sys

import cairo
import gi

gi.require_version("Poppler", "0.18")
gi.require_version("GdkPixbuf", "2.0")
from gi.repository import Poppler, GdkPixbuf


def render(source, output, tilt):
    page = Poppler.Document.new_from_file(source.as_uri(), None).get_page(0)
    width, height = page.get_size()
    scale = 2200 / height
    sheet = cairo.ImageSurface(cairo.FORMAT_RGB24, round(width * scale), 2200)
    ctx = cairo.Context(sheet)
    ctx.set_source_rgb(1, 1, 1)
    ctx.paint()
    ctx.scale(scale, scale)
    ctx.translate(width / 2, height / 2)
    ctx.rotate(math.radians(tilt))
    ctx.translate(-width / 2, -height / 2)
    page.render(ctx)
    if output.suffix == ".png":
        sheet.write_to_png(str(output))
        return
    loader = GdkPixbuf.PixbufLoader.new_with_type("png")
    sheet.write_to_png(loader)
    loader.close()
    loader.get_pixbuf().savev(str(output), "jpeg", ["quality"], ["90"])


if __name__ == "__main__":
    render(Path(sys.argv[1]).resolve(), Path(sys.argv[2]), float(sys.argv[3]))
