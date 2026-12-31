"""Close-up front/side character capture harness (verification only).
Usage: python3 scripts/capture-character.py <outdir> [url] [only-substring]
Requires a running vite dev server and Playwright Chromium.
"""
import sys, json, os, time
from playwright.sync_api import sync_playwright

out = sys.argv[1]
url = sys.argv[2] if len(sys.argv) > 2 else 'http://127.0.0.1:5173/'
only = sys.argv[3] if len(sys.argv) > 3 else ''
os.makedirs(out, exist_ok=True)

# (name, state, opts, camera-kind)
SHOTS = [
    ('blade_held', 'idle', dict(weapon='blade', forceWeaponDrawn=True)),
    ('bow_held', 'idle', dict(weapon='bow', forceWeaponDrawn=True)),
    ('staff_held', 'idle', dict(weapon='staff', forceWeaponDrawn=True)),
    ('blade_hit1', 'melee_slash', dict(weapon='blade', combo=0, progress=0.30)),
    ('blade_hit2', 'melee_slash', dict(weapon='blade', combo=1, progress=0.30)),
    ('blade_hit3', 'melee_slash', dict(weapon='blade', combo=2, progress=0.30)),
    ('bow_draw', 'bow_draw', dict(weapon='bow', bowCharge=0.95)),
    ('bow_hold', 'bow_draw', dict(weapon='bow', bowCharge=0.35)),
    ('bow_release', 'bow_release', dict(weapon='bow', progress=0.1)),
    ('staff_cast', 'staff_cast', dict(weapon='staff')),
    ('stowed_blade', 'idle', dict(weapon='blade', forceWeaponDrawn=False)),
    ('stowed_bow', 'idle', dict(weapon='bow', forceWeaponDrawn=False)),
    ('stowed_staff', 'idle', dict(weapon='staff', forceWeaponDrawn=False)),
    ('grapple', 'grapple', dict(weapon='blade')),
    ('climb', 'climb', dict(weapon='blade')),
    ('glide', 'glide', dict(weapon='blade')),
    ('hoverboard', 'hoverboard', dict(weapon='blade')),
    ('death', 'death', dict(weapon='blade')),
    ('jump_rise', 'rise', dict(weapon='blade')),
    ('run', 'run', dict(weapon='blade')),
]
CAMS = {
    'front': dict(yaw=0.0, dist=2.3, height=1.25, lookH=1.05),
    'side': dict(yaw=1.5708, dist=2.3, height=1.25, lookH=1.05),
    'back': dict(yaw=3.1416, dist=2.3, height=1.25, lookH=1.05),
}

with sync_playwright() as p:
    b = p.chromium.launch(args=['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
    pg = b.new_page(viewport={'width': 800, 'height': 700})
    errs = []
    pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto(url)
    pg.wait_for_function('window.__WINDCREST_DEBUG__ && window.__WINDCREST_DEBUG__.isAssetsLoaded && window.__WINDCREST_DEBUG__.isAssetsLoaded()', timeout=180000)
    pg.evaluate('window.__WINDCREST_DEBUG__.dismissTitle()')
    pg.wait_for_timeout(2500)
    pg.evaluate("window.__WINDCREST_DEBUG__.setTimeOfDay(0.42)")
    pg.add_style_tag(content='body > *:not(canvas){visibility:hidden !important} canvas{visibility:visible !important}')
    for name, state, opts in SHOTS:
        if only and not any(o in name for o in only.split(',')):
            continue
        for cam in (['front', 'side', 'back'] if not name.startswith(('death', 'run')) else ['side']):
            pg.evaluate('([s,o,c])=>{const d=window.__WINDCREST_DEBUG__;d.setShowcasePose(s,o);d.setCloseupCamera(c);}', [state, opts, CAMS[cam]])
            pg.wait_for_timeout(450)
            pg.screenshot(timeout=120000, path=f'{out}/{name}_{cam}.png')
    m = pg.evaluate('(()=>{const d=window.__WINDCREST_DEBUG__;const r={};for(const q of ["performance","balanced"]){d.setQuality(q);d.clearShowcasePose();d.setCloseupCamera(null);}return null})()')
    res = {}
    for q in ['performance', 'balanced', 'high', 'cinematic']:
        pg.evaluate(f"window.__WINDCREST_DEBUG__.setQuality('{q}')")
        pg.wait_for_timeout(1500)
        mi = pg.evaluate('window.__WINDCREST_DEBUG__.getMemoryInfo()')
        res[q] = {'calls': mi['calls']}
    res['audit'] = pg.evaluate('window.__WINDCREST_DEBUG__.getCharacterAudit()')
    res['consoleErrors'] = errs[:10]
    json.dump(res, open(f'{out}/metrics.json', 'w'), indent=2)
    print(json.dumps(res, indent=1))
    b.close()
