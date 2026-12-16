"""Finder layout used by dmgbuild. Coordinates are points in the background artwork."""
from pathlib import Path

app = Path(defines["app"]).resolve()
files = [str(app)]
symlinks = {"Applications": "/Applications"}
icon = str(app / "Contents/Resources/icon.icns")
background = defines["background"]
# Include the 32-point title bar above the 400-point artwork.
window_rect = ((150, 120), (660, 432))
icon_locations = {"Uuli.app": (168, 246), "Applications": (492, 246)}
icon_size = 92
# Keep the native selection label in the dark band above the artwork captions.
text_size = 10
show_toolbar = False
show_status_bar = False
show_pathbar = False
show_sidebar = False
show_tab_view = False
# LZFSE keeps repeated reads of the mounted installer fast during verification.
format = "ULFO"
