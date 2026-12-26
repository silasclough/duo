# Layout of the download window, read by dmgbuild.
import os
app = os.path.join(defines['out'], 'Duo.app'); files = [app]; symlinks = {'Applications': '/Applications'}
background = defines['background']; icon = 'scripts/icon.icns'; format = 'ULFO'
window_rect = ((200, 200), (660, 400)); icon_size = 120; text_size = 13; icon_locations = {'Duo.app': (165, 200), 'Applications': (495, 200)}
