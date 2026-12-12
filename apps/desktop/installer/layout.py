"""Finder layout used by dmgbuild. Coordinates are points in the background artwork."""
from pathlib import Path

app = Path(defines["app"]).resolve()
files = [str(app)]
symlinks = {"Applications": "/Applications"}
icon = str(app / "Contents/Resources/icon.icns")
background = defines["background"]
window_rect = ((150, 120), (660, 400))
icon_locations = {"Uuli.app": (168, 252), "Applications": (492, 252)}
icon_size = 92
text_size = 14
show_toolbar = False
show_status_bar = False
show_pathbar = False
show_sidebar = False
show_tab_view = False
format = "UDZO"
