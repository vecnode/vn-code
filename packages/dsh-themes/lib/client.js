/**
 * dsh-themes - browser half: the pack's CONVERSATION HEADER package.
 *
 * It owns four controls on that header and the appearance overrides that go
 * with them.
 *
 * 1. THE THEMES CONTROL. One small button, the same size and dress as the
 *    header's other icon buttons, sitting immediately LEFT of the shipped
 *    "Open In..." control (both live in the Session header's
 *    `conversation.session.header.utilities` list, right of the shipped
 *    session-panel toggle and page-zoom/capture controls). Pressing it opens a menu holding the appearances the
 *    product already offers - Light, Dark, System, exactly the choice Settings >
 *    General > Appearance presents - plus every theme REGISTERED into the shipped
 *    registry (this pack's own **Nord**, **Monokai**, **Hacker** and **Cyber**,
 *    alpha.12/alpha.13/alpha.19/alpha.24). The
 *    button wears ONE static "appearance" mark (alpha.12) rather than the active
 *    preference's sun/moon: a
 *    registered palette has no shipped glyph to wear, and the menu - and the
 *    tooltip, which names the active theme - is where the choice is.
 *
 *    The preference itself is NOT owned here. `@deepseek-ai/dsh-client-ui-theme`
 *    owns it (`theme` client service): it persists the choice in the form the Host
 *    projects from its own profile entry, resolves `system` through `prefers-color-scheme`, and
 *    ui-layout applies each snapshot to the document (`body[data-ds-dark-theme]`,
 *    the `--dsw-*` tokens). This bundle only reads the published snapshot and
 *    calls `setTheme(id)`, so the header control and the Settings row are the same
 *    switch, and a change made in either place lands in the other.
 *
 *    It also REGISTERS themes through that same service (`ctx.theme.register`) -
 *    the shipped extension point for a third-party palette - and builds the menu
 *    from the registry's own list, so a theme added to this package becomes
 *    selectable by being registered, not by being listed in two places. See the
 *    theme-extensions section below.
 *
 *    The service is resolved lazily (`ctx.get('theme')`), never declared in the
 *    editor-style hard dependency list: a profile that never mounts ui-theme keeps
 *    its header intact, and this control simply reports that the theme service is
 *    unavailable instead of taking another plugin's activation down with it.
 *
 * 2. THE SESSION-LOG DOWNLOAD SEAT (alpha.9). The shipped
 *    `@deepseek-ai/dsh-session-log-export` browser half put a three-dot "more
 *    actions" button into that same utilities list whose menu held exactly ONE
 *    item, "Download session log" - one click to open a menu, a second to pick
 *    the only thing in it. This bundle registers the SHIPPED occupant's id at a
 *    LOWER slot priority, which is a list slot's own shadowing rule (`lowest
 *    renders`), so the seat draws one plain download icon button that starts the
 *    export on the first click. The export is NOT reimplemented: the shipped row
 *    stays mounted (it owns the host half - `/api/session.export` and the
 *    `/export` command) and this control calls the controller its browser half
 *    publishes, so the button and `/export` share one implementation and one busy
 *    state. The seat's preparing/success/error dialog is rendered here from that
 *    same store, so `/export` keeps its feedback. See the download seat section
 *    below.
 *
 * 3. THE SCREENSHOT CONTROL (alpha.10). One more button on the same row, left of
 *    the Themes control, which captures the WHOLE
 *    window - the app is a fixed-viewport shell, so its 100% width and 100%
 *    height are exactly what fills the tab - and saves the PNG to the Desktop of
 *    the machine running the app. The capture itself can only happen in this
 *    page: `getDisplayMedia` asks the browser for the current tab's own surface,
 *    one frame is drawn into a canvas and encoded as a PNG. Real pixels, so what
 *    the app draws with canvas, with compositor effects or inside an open dialog
 *    is in the picture - which is why this is used instead of a DOM-to-canvas
 *    library.
 *
 *    The FILE does not go through the browser's downloads: the PNG is POSTed to
 *    this package's own host route (`/api/dsh-themes/screenshot`), which writes
 *    it to the host's Desktop under `vncode-<timestamp>.png` and answers the
 *    path, so one click produces a real file on the host with no save dialog and
 *    no clutter in the download folder. A profile that runs this bundle without
 *    its Node half still gets the picture: the browser's own download is the
 *    fallback, and the toast says which of the two happened. See the screenshot
 *    section below.
 *
 * 4. THE PAGE-ZOOM CONTROL (alpha.15). The fourth occupant of the same list, one
 *    right of the Screenshot control. One
 *    magnifier button that drops a small menu holding the CURRENT level and two
 *    entries, `Zoom in` and `Zoom out` - the same act as the browser's own
 *    Ctrl+ / Ctrl- (and Ctrl+wheel) PAGE zoom, which is why the control exists:
 *    a Chrome tab has that keyboard gesture, but nothing that shows the level in
 *    force, and the header control puts both in reach of the mouse.
 *
 *    HOW IT ZOOMS. `zoom` on the document element - one inline declaration on
 *    <html>, removed again at 100% so a page nobody has zoomed is byte-for-byte
 *    the page the harness shipped. That is engine-neutral CSS (Chromium/WebKit
 *    have always had it, Firefox since 126), so the SAME code path zooms a
 *    Chrome tab and the shell's WebView, with no host half, no Tauri API and no
 *    permission: the bundle stays browser-only. Chromium divides the initial
 *    containing block by the zoom, so `html,body,#root{height:100%}` - the
 *    shell's own dress - still fills the window exactly, and the ladder is
 *    Chrome's own rungs CUT AT 50% AND 200%, because the button is inside the
 *    page it zooms: see the ladder's own note for the measurement behind that
 *    ceiling. The level is remembered in `localStorage` and re-applied before
 *    this row's first render, because in the shell there is no browser zoom to
 *    remember it instead. See the zoom section below.
 *
 *    THE ONE PIECE OF FRAME GEOMETRY IT HAD TO PUT BACK (alpha.16, corrected in
 *    alpha.28). A root `zoom` divides the initial containing block, so the
 *    frame's own `getBoundingClientRect()` comes back SCALED while the right
 *    bar's outer resize seam is placed by pixel arithmetic in layout pixels. At
 *    100% the two are the same number; with a level in force the seam slides
 *    away from the edge it belongs on and the bar can no longer be dragged
 *    there - in the desktop window, the one host the control exists for, that
 *    reads as "the right bar stops being resizable after I zoom". One rule,
 *    `installZoomSeam`, puts it back; it is gated on the root marker a live zoom
 *    writes, so at the resting level the frame's own inline `left` is
 *    untouched. It anchors the seam to the PANEL, not to the column - see the
 *    measurement recorded with the rule.
 *
 * It also carries the pack's appearance OVERRIDES - rules that hold one surface
 * on a fixed palette regardless of the app theme, or give a core surface the
 * frame's own dress. The first (alpha.2) is the
 * Markdown paper: the RENDERED Markdown view the shipped document preview draws
 * keeps a white page in the dark theme, by re-declaring ui-theme's own light
 * declarations on its root (see the paper section below). The second (alpha.3) is
 * the Markdown **chrome** override: a rendered Markdown page has one viewer, so
 * the preview header's viewer menu - which the shipped implementation fills with
 * "Markdown" and the plain-text fallback - is hidden on Markdown tabs (the way
 * to the editable surface is the editor's own **Edit** button on the page). The
 * third (alpha.4) is the left column's **top bar**: the sidebar's branding row
 * becomes the same 76px band, ending in the same hairline, that the middle and
 * right columns already open with (see the top bar section below). The fourth
 * (alpha.9) is the **header ring**: the right bar's own collapse/expand toggle in
 * the header corner is the one icon button on that bar that could not be given
 * the group's round outline where it lives (it belongs to a GENERATED forked
 * bundle), so one rule keyed on the header's stable corner marker gives it the
 * same ring this package's two header buttons draw themselves. The fifth
 * (alpha.22) is the left column's **order**: the global panel rows move from
 * above the workspaces region to the foot, immediately above Settings (see the
 * sidebar-order section below). The sixth (alpha.22) is the fullscreen right
 * panel's **width**: at a page zoom the fork's inline `100vw` paints the panel
 * at `zoom x` the app viewport, so while a fullscreen panel exists the column
 * stops being its containing block and the width becomes a PERCENTAGE of the
 * frame - the one box that is the whole viewport at every level (see the seam
 * section below; it is the same root cause the alpha.16 seam rule already
 * repairs one box over). The seventh (alpha.25) is the **band lines**: the same
 * hairline the band already ends in, drawn a second time in the MIDDLE of that
 * band - on the frame's y=40 in ALL THREE columns, which is why the right bar's
 * is hung 2px into the row below its 38px tab strip rather than on the strip's
 * own edge - plus the 38px bar the right bar's Start tab was the only tab to be
 * missing and the bar surface that row needs. The eighth (alpha.27) is the
 * **top row's centre**: that second hairline splits every band into a 40px top
 * row and a 36px one below it, so all three columns' top-row furniture - the
 * branding row's mark, name and collapse toggle, the conversation title and its
 * 28px controls, the right bar's tab chips - is centred on the frame's y=20
 * rather than sitting on the rule at y=40 (see the band-lines section below).
 * All of
 * them are plain engine-neutral CSS, so they hold
 * in every browser the Web GUI runs in.
 *
 * Module-table format of every core client package; no build step.
 */
/* global window, document */
window.__ModuleLoader__.load({
  id: 'dsh-themes',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const React = require('react')
    const h = React.createElement
    const primitives = require('@deepseek-ai/dsh-client-ui-primitives')
    const { Button, Menu, Modal, Toast, Tooltip } = primitives
    // The band's action strip (alpha.29) is the one thing in this bundle that
    // mounts a React root of its own, outside any slot - see the band section.
    // Resolved defensively: a module table without it costs the strip, not the
    // bundle (a `require` that throws here would take every control with it).
    let reactDom = null
    try {
      reactDom = require('react-dom/client') ?? null
    } catch (err) {
      reactDom = null
    }

    // ---------------------------------------------------------------------
    // THE GLYPHS, RESOLVED BY NAME (alpha.23).
    //
    // WHAT WENT WRONG. `@deepseek-ai/dsh-client-ui-primitives` renamed every
    // `…16` glyph export to `…Regular` on the 0.2.0-rc.2 line, and this package
    // still asked for the old spelling: the glyph it wanted for the download seat
    // (`IconDownloadOutline16`) is not an export there, so the read was
    // `undefined`, `h(undefined, …)` threw "Element type is invalid" the moment
    // the seat rendered, and the ABDICATION below did the rest.
    //
    // WHY THAT WAS NOT MERELY A BROKEN ICON. The slots core treats a render crash
    // as ABDICATION: the crashed entry is retired from its cell and the next
    // entry for the same id takes the seat. So the failure the reader saw was not
    // an empty header - it was the SHIPPED `session-log-download` occupant coming
    // back, i.e. the three-dot "More actions" menu this package had replaced with
    // one download button. The same trap would have taken the Themes control's
    // three preference glyphs (light / dark / system) with it.
    //
    // THE RULE, THEREFORE. No glyph is ever read straight off the primitives
    // object: each one is looked up through the spellings the harness lines have
    // used, newest first, and a name that resolves to nothing is ONE warning plus
    // a placeholder component - never `undefined`. A header seat must not be lost
    // to a renamed export, and `scripts/checks/check-client-bundles.mjs` now
    // fails the build when a name this package reads is absent from the pinned
    // line, so the next rename is caught by the check rather than by the reader.
    // ---------------------------------------------------------------------
    /** The glyph names a warning was already printed for (one line per glyph). */
    const GLYPH_WARNED = new Set()
    /** The placeholder a glyph that no spelling resolved draws (a 16px dot). */
    const PlaceholderGlyph = (props) =>
      h(
        'svg',
        {
          width: (props && props.size) || 16,
          height: (props && props.size) || 16,
          viewBox: '0 0 16 16',
          'aria-hidden': 'true',
          focusable: 'false',
        },
        h('circle', { cx: 8, cy: 8, r: 1.6, fill: 'currentColor' }),
      )
    /**
     * Resolve one of the shipped glyphs by any of the names it has had.
     * @param names - candidate export names, newest spelling first.
     * @returns the primitive's glyph, else the placeholder (with one warning).
     */
    function glyphOf(names) {
      for (const name of names) {
        // A `React.memo` glyph is an OBJECT, not a function, so both shapes count
        // (the same trap dsh-editor's engine guard documents).
        const candidate = primitives[name]
        if (candidate !== undefined && candidate !== null) return candidate
      }
      const wanted = names.join(' | ')
      if (!GLYPH_WARNED.has(wanted)) {
        GLYPH_WARNED.add(wanted)
        // eslint-disable-next-line no-console
        console.warn(
          '[dsh-themes] none of the shipped glyphs ' +
            wanted +
            ' exists in this harness line; a placeholder is drawn instead',
        )
      }
      return PlaceholderGlyph
    }

    /**
     * The shipped download glyph the removed Session-log menu item carried. It is
     * the seat's whole visible mark, so it must never resolve to `undefined`.
     */
    const DownloadGlyph = glyphOf(['IconDownloadOutlineRegular', 'IconDownloadOutline16'])
    /** The copy glyph the new header Copy-session control wears. */
    const CopyGlyph = glyphOf(['IconCopyOutlineRegular', 'IconCopyOutline16'])
    /** The status glyphs the screenshot toast wears (the shipped check / warning pair). */
    const CheckGlyph = glyphOf(['IconCheckOutlineRegular', 'IconCheckOutline16'])
    const WarningGlyph = glyphOf(['IconWarningOutlineRegular', 'IconWarningOutline16'])

    // ---------------------------------------------------------------------
    // Constants
    // ---------------------------------------------------------------------
    /** The slot id of the Themes occupant in the header utilities list. */
    const THEMES_ID = 'dsh-themes'
    /** Version marker, logged at activation so a fresh bundle is easy to verify. */
    const PLUGIN_VERSION = '0.1.0-alpha.36'
    /** The client service (@deepseek-ai/dsh-client-ui-theme) that owns the preference. */
    const THEME_SERVICE = 'theme'
    /**
     * The profile entry ui-theme OWNS - and so the settings form its durable
     * fields live in - read-only here and for one purpose: its revision tells a
     * deliberate built-in choice apart from ui-theme re-adopting its durable
     * value (see `reconcileTheme`).
     */
    const THEME_SERVICE_NAMESPACE = 'ui-theme'
    /** A read-only binding to that entry's form, resolved lazily by `apply`. */
    let durableScope = null
    /** The Session header's utilities slot (the group the Open In control sits in). */
    const HEADER_SLOT = 'conversation.session.header.utilities'
    /** Order of the shipped Open In control in that slot; this one sits to its left. */
    const OPEN_IN_APP_ORDER = -10
    /** This control's order: right of the session-panel toggle at -10. */
    const HEADER_ORDER = -1
    /** The locale namespace owning every control's copy in this package. */
    const LOCALE_NS = 'themes'
    /**
     * The Session-log download seat (alpha.9): the SHIPPED occupant's own id. A
     * list slot renders one occupant per id - the lowest priority registration -
     * so sharing the id with the shipped three-dot button is exactly what makes
     * this package's download button the rendered one.
     */
    const DOWNLOAD_SEAT_ID = 'session-log-download'
    /** The seat's order (the shipped occupant's own), so the button does not move. */
    const DOWNLOAD_SEAT_ORDER = 0
    /** One below the shipped occupant's default `0`: lower renders, so this one wins. */
    const DOWNLOAD_SEAT_PRIORITY = -10
    /**
     * The shipped client service that owns the export
     * (`@deepseek-ai/dsh-session-log-export`'s browser half:
     * `download(sessionId)` / `dismiss(sessionId)` / `.store`).
     */
    const DOWNLOAD_SERVICE = 'sessionLogDownload'
    /**
     * The screenshot control (alpha.10): its occupant id in the same utilities
     * list, and its order - one step LEFT of the Themes control, because a list
     * slot renders lowest order first.
     */
    const SCREENSHOT_ID = 'dsh-themes-screenshot'
    const SCREENSHOT_ORDER = -2
    /** The host route that writes the PNG to this machine's Desktop. */
    const SCREENSHOT_ROUTE = '/api/dsh-themes/screenshot'
    /** The saved file's name pattern, the same one the Node half falls back to. */
    const SCREENSHOT_PREFIX = 'vncode-'
    /**
     * The page-zoom control (alpha.15): its occupant id in the same utilities
     * list, and its order - one step LEFT of the Screenshot control, one more
     * step of the same rule (a list slot renders lowest order first).
     */
    const ZOOM_ID = 'dsh-themes-zoom'
    const ZOOM_ORDER = -3
    /**
     * The Copy-session-as-Markdown header icon: right of the download seat and
     * left of the command-bar control, so the two export marks sit together.
     */
    const COPY_SESSION_ID = 'dsh-themes-copy-session'
    const COPY_SESSION_ORDER = 10
    /**
     * The LADDER the control walks, as percentages: Chrome's own zoom steps,
     * so a click lands on the same levels the Ctrl+ / Ctrl- keyboard gesture
     * does - CUT AT BOTH ENDS.
     *
     * THE TOP RUNG IS 200% ON PURPOSE, and it is measured, not guessed. The
     * button lives INSIDE the page it zooms, and a browser zoom shrinks the
     * layout viewport (`zoom` on the root divides the initial containing block
     * by the factor - that reflow is what makes it a page zoom rather than a
     * magnifier), so the header's utilities row - a crumb plus four 28px
     * buttons, ~400px of min-content - eventually needs more room than the
     * window has left. Measured on the real shell at 1378x802: 300% still puts
     * this button at x=1044 inside the window, 400% puts it at x=1392, i.e.
     * past the right edge, and 500% pushes the whole header out. A rung whose
     * top hides the way back down is not offered: without it the only rescues
     * would be Ctrl+- in a browser (which the shell does not have) or clearing
     * localStorage by hand.
     *
     * THE BOTTOM RUNG IS 50% for the same kind of reason, one of degree: this
     * is a shell an agent works in, and 25% renders its text unreadable. The
     * levels in between are Chrome's own.
     */
    const ZOOM_STEPS = [50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200]
    /** The resting level: no declaration at all is written at this one. */
    const ZOOM_DEFAULT = 100
    /**
     * Where the level is remembered. `localStorage` and not a settings
     * namespace: this pack ships no persistence of its own, the preference is
     * per-ORIGIN exactly like the browser zoom it mirrors, and the shell the
     * control was built for has a WebView with one stable origin - so the level
     * survives a restart there, which the keyboard gesture it replaces does not
     * offer at all.
     */
    const ZOOM_KEY = 'dsh-themes.page-zoom'
    /**
     * The marker a LIVE zoom puts on the document element (alpha.16), and the
     * gate the seam override is keyed on.
     *
     * It exists for exactly one rule. A root `zoom` divides the initial
     * containing block, so the frame's own `getBoundingClientRect()` comes back
     * SCALED while the right bar's outer resize seam is placed by pixel
     * arithmetic in layout pixels - the one piece of frame geometry that mixes
     * the two - and the seam lands tens of pixels away from the right column's
     * edge, where nothing can grab it. `installZoomSeam` puts it back with a
     * rule that places the seam from the LAYOUT instead.
     *
     * The gate is what keeps this honest: at the resting level the attribute is
     * absent, no rule of this package's matches the seam at all, and the page is
     * exactly the page the harness shipped. The marker is set and cleared in
     * `applyZoom`, beside the declaration it belongs to.
     */
    const ZOOM_MARKER = 'data-dsh-page-zoomed'
    /**
     * The app mark, from `assets/vncode.svg` at the pack root: a black circle
     * centred on (12,12) in its own 24px box, with a 1px transparent margin.
     *
     * The margin is the point. The mark is drawn into boxes the app paints with
     * `overflow:hidden` - the sidebar's brand button is exactly 24px tall - and an
     * edge-to-edge circle loses a fraction of a pixel on each side there, which is
     * what alpha.7's disc looked like. The artwork carries the inset instead, so no
     * container can shave it.
     *
     * Inlined as a data URI rather than served: the mark is a few hundred bytes and
     * this way the branding needs no route, no request and no Node half (the
     * package's row is a deliberate no-op). The asset file stays the source of
     * truth, and the tracked check compares this URI's geometry against it so the
     * two cannot drift.
     */
    const MARK_ICON =
      'data:image/svg+xml,' +
      encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="#000000"/></svg>')
    /** The empty-conversation hero's mark box, where its whale sits (34x25). */
    const HERO_MARK_SLOT_CLASS = '.pXSMma_fishHitbox'
    /** The icon's size in the hero: the headline is 26px on a 32px line. */
    const HERO_MARK_SIZE = 26

    // ---------------------------------------------------------------------
    // Styles - the header's own icon-button dress (28px square, 28px radius,
    // 6px padding, a 15px glyph), so the controls in this package are the size
    // of the ones beside them in both appearances. Both of them share the class.
    //
    // alpha.9 adds the hairline RING. The bar's icon buttons are meant to read
    // as one group, and the pack's command-bar control (`.dsc-btn`, which is also
    // the dress the shipped `session-log-download` more-button and the bar's own
    // toggle were cut from) wears a `.5px` outline; this package's buttons wore
    // none, so they sat bare among them. The ring is `--dsw-alias-border-l3` -
    // the token the command-bar control already uses - and `box-sizing:border-box`
    // keeps the box exactly 28px with the outline inside it.
    //
    // alpha.10 added the CAPTURE rule; alpha.11 narrows it to the tooltip alone.
    // The screenshot control marks the document (`html[data-dsh-screenshot]`, set
    // for the one frame it grabs) and this rule takes the open TOOLTIP BUBBLE out
    // of that frame: a hover card is not part of the interface, and the pointer is
    // still parked on the button that started the capture. The controls
    // themselves stay in the picture - this header IS the interface being
    // photographed, and a shot that silently dropped the three buttons this
    // package owns was a hole in the record. The selector is the shipped Tooltip's
    // own semantic marker (`role="tooltip"` on its bubble span), never a hashed
    // class, so it holds for every Tooltip in the app and cannot drift with the
    // harness line.
    // ---------------------------------------------------------------------
    const css = `
.dst-slot{display:inline-flex;align-items:center}
.dst-button{width:28px;height:28px;box-sizing:border-box;color:var(--dsw-alias-label-secondary);cursor:pointer;background:0 0;border:.5px solid var(--dsw-alias-border-l3,rgba(127,127,127,.3));border-radius:28px;flex:none;justify-content:center;align-items:center;padding:6px;display:inline-flex}
.dst-button svg{width:15px;height:15px}
.dst-button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.dst-button:disabled{cursor:default;opacity:.5}
.dst-button:focus-visible{outline:.5px solid var(--dsw-alias-state-accent,#4f8cff);outline-offset:1px}
.dst-band{position:absolute;left:16px;right:16px;top:44px;height:28px;display:flex;align-items:center;gap:6px}
html .hHd-Xa_root.hHd-Xa_collapsed .dst-band{display:none}
html:has([data-dsh-themes-band]) .hHd-Xa_panelList{display:none}
html:has([data-dsh-themes-band]) .hHd-Xa_footArea [aria-haspopup="dialog"]{display:none}
/* alpha.35: the band carries Settings, Feedback and Sign in now, so the foot's
   settings block would be a second copy of the same three doors in the same
   column. Hiding it does NOT break the band's clicks: a display:none control
   still takes a programmatic click, and the band presses exactly those controls.
   A profile without this row keeps the shipped block, because the rule is
   gated on the band having mounted. */
html:has([data-dsh-themes-band]) .hHd-Xa_settingsArea{display:none}
/* The band's Skills button is the pack's ONE Skills entry point. dsh-skills also
   registers a book icon in the conversation header; with the band mounted that
   is a second door to the same dialog, so the header one is hidden - not
   removed, because it is what the band's button CLICKS (its click handler
   carries the session id the browser resolves its folder from), and a
   display:none control still takes a programmatic click. A profile without this
   row keeps the header control as its only way in. */
html:has([data-dsh-themes-band]) [data-dsh-skills="button"]{display:none}
html[data-dsh-screenshot] [role=tooltip]{visibility:hidden}
/* SCROLLBARS - across the app, not one pane at a time. The shipped shell styles
   the thumb (a 2px transparent border and a radius) but never sets a WIDTH, so
   every list, pane and editor keeps Chromium's 15px native bar. This sets it to
   16px on both axes - a hair over the native bar, and 8px under the 24px cut
   that still read as a slab in a narrow pane - and raises the contrast on the
   LIGHT page, where a 15px grey sliver on white is the thing people lose.
   Three facts the rules depend on:
   - !important and the "html " prefix are deliberate. The shell's own
     ::-webkit-scrollbar-thumb rule and the CSS modules a tab mounts later both
     target the same pseudo-element, and a rule that lost that race would leave
     the bar at 15px with nothing here able to tell.
   - scrollbar-width is NOT touched: Chromium honours it OVER the webkit
     pseudo-element, and the shell uses "none" on strips that must stay bare.
     This changes thickness, never visibility.
   - The track's margin is reset because the shell insets it by 6px; at 16px
     wide that would leave an 18px track for a 4px thumb border - a 4px sliver.
     4px of transparent border on each side leaves an 8px thumb, with the radius
     carrying the pill. */
html ::-webkit-scrollbar,::-webkit-scrollbar{width:16px!important;height:16px!important}
html ::-webkit-scrollbar-track,::-webkit-scrollbar-track{background:transparent!important;margin:0!important}
html ::-webkit-scrollbar-thumb,::-webkit-scrollbar-thumb{background-color:var(--dsw-alias-border-l2,rgba(127,127,127,.32))!important;border:4px solid transparent!important;border-radius:16px!important;background-clip:content-box!important;min-height:32px}
html ::-webkit-scrollbar-thumb:hover,::-webkit-scrollbar-thumb:hover{background-color:var(--dsw-alias-label-tertiary,rgba(127,127,127,.5))!important}
html ::-webkit-scrollbar-corner,::-webkit-scrollbar-corner{background:transparent}
body:not([data-ds-dark-theme]) ::-webkit-scrollbar-thumb{background-color:rgba(0,0,0,.38)!important}
body:not([data-ds-dark-theme]) ::-webkit-scrollbar-thumb:hover{background-color:rgba(0,0,0,.6)!important}
body:not([data-ds-dark-theme]) ::-webkit-scrollbar-track{background:rgba(0,0,0,.05)!important}
body[data-ds-dark-theme] ::-webkit-scrollbar-thumb{background-color:rgba(255,255,255,.28)!important}
body[data-ds-dark-theme] ::-webkit-scrollbar-thumb:hover{background-color:rgba(255,255,255,.45)!important}
`
    const CSS_TAG = 'dsh-themes/themes.css'
    if (typeof document !== 'undefined' && !document.querySelector('style[data-plugin-css=' + JSON.stringify(CSS_TAG) + ']')) {
      const tag = document.createElement('style')
      tag.dataset.plugin = 'dsh-themes'
      tag.dataset.pluginCss = CSS_TAG
      tag.textContent = css
      document.head.appendChild(tag)
    }

    // ---------------------------------------------------------------------
    // Dictionaries (the control's own copy - the product's Appearance row
    // words the same three choices, but its namespace belongs to ui-theme).
    // ---------------------------------------------------------------------
    /** Simplified Chinese dictionary (the key-set source of truth). */
    const zh = {
      'theme.title': '主题',
      'theme.light': '浅色',
      'theme.dark': '深色',
      'theme.system': '跟随系统',
      'theme.nord': 'Nord',
      'theme.monokai': 'Monokai',
      'theme.hacker': 'Hacker',
      'theme.cyber': 'Cyber',
      'theme.current': '主题：{name}',
      'theme.menu': '选择应用主题',
      'theme.unavailable': '主题服务不可用',
      'download.title': '下载 Session 日志',
      'download.busy': '正在准备 Session 压缩包',
      'download.unavailable': 'Session 导出不可用',
      'download.preparingTitle': '正在导出 Session',
      'download.preparingDescription': '正在准备包含当前 Session、子 Session 和附件的 ZIP 文件。',
      'download.successTitle': 'Session 导出已开始下载',
      'download.successDescription': '浏览器正在下载 Session ZIP 文件。',
      'download.errorTitle': 'Session 导出失败',
      'download.close': '关闭',
      'download.commandFailed': '无法启动 Session 导出。',
      'screenshot.title': '截图并保存到桌面',
      'screenshot.busy': '正在截图',
      'screenshot.saved': '截图已保存到 {path}',
      'screenshot.downloaded': '截图已交给浏览器下载',
      'screenshot.failed': '截图失败',
      'screenshot.unsupported': '当前环境不支持网页截图（需要 HTTPS 或 localhost）',
      'screenshot.cancelled': '截图已取消',
      'copyMarkdown.title': '\u590d\u5236\u4f1a\u8bdd\u4e3a Markdown',
      'copyMarkdown.busy': '\u6b63\u5728\u51c6\u5907\u4f1a\u8bdd Markdown',
      'copyMarkdown.copied': '\u4f1a\u8bdd\u5df2\u590d\u5236\u4e3a Markdown\u3002',
      'copyMarkdown.failed': '\u65e0\u6cd5\u5c06\u4f1a\u8bdd\u590d\u5236\u4e3a Markdown\u3002',
      'zoom.current': '页面缩放：{percent}%',
      'zoom.level': '当前 {percent}%',
      'zoom.in': '放大',
      'zoom.out': '缩小',
    }
    /** English dictionary, key-identical to the Chinese source of truth. */
    const en = {
      'theme.title': 'Theme',
      'theme.light': 'Light',
      'theme.dark': 'Dark',
      'theme.system': 'System',
      'theme.nord': 'Nord',
      'theme.monokai': 'Monokai',
      'theme.hacker': 'Hacker',
      'theme.cyber': 'Cyber',
      'theme.current': 'Theme: {name}',
      'theme.menu': 'Choose the app theme',
      'theme.unavailable': 'The theme service is unavailable',
      'download.title': 'Download session log',
      'download.busy': 'Preparing the session archive',
      'download.unavailable': 'Session export is unavailable',
      'download.preparingTitle': 'Exporting Session',
      'download.preparingDescription': 'Preparing a ZIP containing this Session, its sub-Sessions, and attachments.',
      'download.successTitle': 'Session download started',
      'download.successDescription': 'The browser is downloading the Session ZIP.',
      'download.errorTitle': 'Session export failed',
      'download.close': 'Close',
      'download.commandFailed': 'Could not start the Session export.',
      'screenshot.title': 'Screenshot to the Desktop',
      'screenshot.busy': 'Capturing the window',
      'screenshot.saved': 'Screenshot saved to {path}',
      'screenshot.downloaded': 'Screenshot handed to the browser download',
      'screenshot.failed': 'The screenshot failed',
      'screenshot.unsupported': 'This browser cannot capture the page here (HTTPS or localhost is required)',
      'screenshot.cancelled': 'The screenshot was cancelled',
      'copyMarkdown.title': 'Copy session as Markdown',
      'copyMarkdown.busy': 'Preparing the session Markdown',
      'copyMarkdown.copied': 'Session copied as Markdown.',
      'copyMarkdown.failed': 'Could not copy the session as Markdown.',
      'zoom.current': 'Page zoom: {percent}%',
      'zoom.level': 'Current {percent}%',
      'zoom.in': 'Zoom in',
      'zoom.out': 'Zoom out',
    }

    /**
     * The three preferences ui-theme owns, in the Settings row's order. Their
     * glyphs go through `glyphOf` for the reason the block above gives: a bare
     * `primitives.…` that the pinned line no longer exports would take this whole
     * control out of the header.
     */
    const PREFERENCES = [
      { id: 'light', label: 'theme.light', Icon: glyphOf(['IconLightOutlineRegular', 'IconLightOutline16']) },
      { id: 'dark', label: 'theme.dark', Icon: glyphOf(['IconDarkOutlineRegular', 'IconDarkOutline16']) },
      {
        id: 'system',
        label: 'theme.system',
        Icon: glyphOf(['IconFollowsystemOutlineRegular', 'IconFollowsystemOutline16']),
      },
    ]

    /**
     * What the control renders when the theme service has not answered: the
     * product's own default preference. `revision: -1` marks it as "unknown",
     * so the first real snapshot always replaces it.
     */
    const UNKNOWN_SNAPSHOT = Object.freeze({
      preference: 'system',
      active: Object.freeze({ id: 'system', colorScheme: 'light' }),
      revision: -1,
    })

    // ---------------------------------------------------------------------
    // THEME EXTENSIONS (alpha.12).
    //
    // The themes this pack ADDS to the shipped registry, and the single glyph
    // the header button wears.
    //
    // THE EXTENSION POINT IS THE SHIPPED ONE. `ctx.theme`
    // (`@deepseek-ai/dsh-client-ui-theme`) is a real registry:
    // `register({ id, colorScheme, tokens })` adds a theme whose alias-token
    // overrides ui-layout's presenter writes as INLINE CSS variables on `body`,
    // over whichever base palette `colorScheme` selects; `getTheme()` publishes
    // every registered theme in `snapshot.themes`; `setTheme(id)` selects one.
    // Nothing about the theme system is reimplemented here - this package
    // registers palettes, and the control's menu is built FROM THE REGISTRY, so
    // adding a theme is registering it and nothing else.
    //
    // WHY THE ALIAS LAYER, NOT THE `--dsw-static-*` RAMP. A static is shared by
    // roles that are not the same role (in the dark palette
    // `neutral-bluish-50` is both the primary label and the brand fill), so
    // recoloring the ramp drags unrelated surfaces along with it. The alias
    // layer is the semantic one, and it is the layer ui-theme documents as the
    // third-party surface.
    //
    // WHAT IS NOT PERSISTED. ui-theme's durable preference schema accepts
    // `light` / `dark` / `system` only, so an extension theme is an IN-PROCESS
    // choice: `setTheme('nord')` applies at once, and a reload (or a settings
    // re-adopt) returns to the durable built-in. That is the shipped boundary,
    // not something this registration can lift - which is also why nothing here
    // remembers the choice behind the service's back.
    // ---------------------------------------------------------------------
    /**
     * The Themes control's glyph: a half-filled disc.
     *
     * The button used to wear the ACTIVE preference's own icon - a sun for
     * Light, a moon for Dark, a display for System - which made one button mean
     * three things and had nothing to draw for a registered theme. It now draws
     * one "appearance" mark whatever is active; the menu, and the tooltip that
     * names the active theme, carry the choice. Drawn here in the weight of the
     * icons beside it (a 16px box, a 1.2px `currentColor` outline), because the
     * shipped primitive set has no palette/appearance glyph.
     */
    function IconThemeOutline16(props) {
      const size = props && typeof props.size === 'number' ? props.size : 16
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 16 16',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.2,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
          focusable: 'false',
        },
        // The filled half first, so the outline sits on top of it.
        h('path', { d: 'M8 2.4A5.6 5.6 0 0 1 8 13.6Z', fill: 'currentColor', stroke: 'none' }),
        h('circle', { cx: '8', cy: '8', r: '5.6' }),
      )
    }

    /**
     * Nord's own glyph in the menu: a six-spoke snowflake - the palette is named
     * for the north, and a registered theme is allowed to look like itself. Same
     * 16px box and the same 1.2px weight as every other glyph in that menu.
     */
    function IconSnowflakeOutline16(props) {
      const size = props && typeof props.size === 'number' ? props.size : 16
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 16 16',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.2,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
          focusable: 'false',
        },
        h('path', { d: 'M8 2.6v10.8' }),
        h('path', { d: 'M3.32 5.3 12.68 10.7' }),
        h('path', { d: 'M12.68 5.3 3.32 10.7' }),
      )
    }

    /**
     * Monokai's own glyph in the menu: a pair of braces - the palette is a
     * syntax-highlighting scheme, and braces are the mark it is usually drawn
     * with. Same 16px box and the same 1.2px weight as every other glyph in that
     * menu.
     */
    function IconBracesOutline16(props) {
      const size = props && typeof props.size === 'number' ? props.size : 16
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 16 16',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.2,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
          focusable: 'false',
        },
        h('path', {
          d: 'M6.5 2.5c-1.5 0-2 1-2 2.2 0 1.3-.2 1.9-1.5 2.3 1.3.4 1.5 1 1.5 2.3 0 1.2.5 2.2 2 2.2',
        }),
        h('path', {
          d: 'M9.5 2.5c1.5 0 2 1 2 2.2 0 1.3.2 1.9 1.5 2.3-1.3.4-1.5 1-1.5 2.3 0 1.2-.5 2.2-2 2.2',
        }),
      )
    }

    /**
     * Hacker's own glyph in the menu: the prompt - a chevron and a cursor bar,
     * `>_`, the mark a terminal is drawn with and the palette is named for. Same
     * 16px box and the same 1.2px weight as every other glyph in that menu.
     */
    function IconTerminalOutline16(props) {
      const size = props && typeof props.size === 'number' ? props.size : 16
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 16 16',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.2,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
          focusable: 'false',
        },
        h('path', { d: 'M3.2 4.6 6.2 8l-3 3.4' }),
        h('path', { d: 'M8.4 11.4h4.4' }),
      )
    }

    /**
     * Cyber's own glyph in the menu: a chip - a die with four pins a side, the
     * mark a machine is drawn with. Hacker's `>_` is the terminal a PALETTE is
     * named for; this one has to say "circuit" and not repeat it. Same 16px box
     * and the same 1.2px weight as every other glyph in that menu.
     */
    function IconCircuitOutline16(props) {
      const size = props && typeof props.size === 'number' ? props.size : 16
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 16 16',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.2,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
          focusable: 'false',
        },
        h('rect', { x: '4.4', y: '4.4', width: '7.2', height: '7.2', rx: '1.2' }),
        h('rect', { x: '6.9', y: '6.9', width: '2.2', height: '2.2', rx: '0.4' }),
        h('path', { d: 'M6.4 2.4v2' }),
        h('path', { d: 'M9.6 2.4v2' }),
        h('path', { d: 'M6.4 11.6v2' }),
        h('path', { d: 'M9.6 11.6v2' }),
        h('path', { d: 'M2.4 6.4h2' }),
        h('path', { d: 'M2.4 9.6h2' }),
        h('path', { d: 'M11.6 6.4h2' }),
        h('path', { d: 'M11.6 9.6h2' }),
      )
    }

    /**
     * NORD (nordtheme.com) on the DARK base palette: Polar Night surfaces
     * (`nord0`-`nord3`), Snow Storm text (`nord4`-`nord6`), Frost accents
     * (`nord7`-`nord10`) and Aurora states (`nord11`-`nord15`).
     *
     * Every name here is an alias the app already asks for, so the palette
     * reaches the surfaces the shipped dark palette reaches: the bars, the
     * panes, menus, buttons, code blocks, scrollbars, tooltips and the four
     * state colours. Aliases NOT named here keep their shipped dark value - the
     * scrims (`bg-mask-*`), the elevation strokes and the shadow scale are
     * scheme-neutral black/white alphas and read correctly on Polar Night
     * unchanged.
     */
    const NORD_TOKENS = Object.freeze({
      // Polar Night: the surface ladder, page -> raised -> elevated. `nord0` is
      // the page for the conversation AND the sidebar, the way vscode-nord
      // draws editor and sidebar alike; the columns are separated by the frame's
      // own hairline, not by a lighter rail.
      '--dsw-alias-bg-base': '#2e3440',
      '--dsw-specific-sidebar-fill': '#2e3440',
      '--dsw-alias-bg-layer-1': '#3b4252',
      '--dsw-alias-bg-layer-2': '#3b4252',
      '--dsw-alias-bg-layer-3': '#434c5e',
      '--dsw-alias-bg-overlay': '#434c5e',
      '--dsw-alias-bg-module-platform': '#3b4252',
      '--dsw-alias-bg-multi-select': '#434c5e',
      '--dsw-alias-bg-skeleton': '#d8dee914',
      '--dsw-specific-menu': '#434c5e',
      '--dsw-specific-selector': '#434c5e',
      '--dsw-specific-bubble': '#3b4252',
      '--dsw-specific-bubble-highlight': '#434c5e',
      '--dsw-specific-input-major': '#3b4252',
      '--dsw-specific-login-input': '#2e3440',
      '--dsw-specific-sidebar-nav-item-hover': '#3b4252',
      '--dsw-specific-sidebar-nav-item-active': '#434c5e',
      '--dsw-specific-sidebar-nav-item-active-accent': '#4c566a',
      '--dsw-specific-tip': '#3b4252',
      '--dsw-alias-tooltip-bg': '#434c5e',
      '--dsw-alias-toast-bg': '#434c5e',
      // Snow Storm and Frost: the text ladder. `nord6` is the body, `nord4`
      // the secondary tier, `nord9` the muted one.
      '--dsw-alias-label-primary': '#eceff4',
      '--dsw-alias-label-primary-bluish': '#eceff4',
      '--dsw-alias-label-primary-dimmed': '#d8dee9',
      '--dsw-alias-label-primary-inverted': '#2e3440',
      '--dsw-alias-label-primary-foreground': '#2e3440',
      '--dsw-alias-label-secondary': '#d8dee9',
      '--dsw-alias-label-tertiary': '#81a1c1',
      '--dsw-alias-label-caption': '#81a1c1',
      '--dsw-alias-label-dimmed': '#4c566a',
      // Frost: the accent. `nord8` is the brand (switches, focus rings, the
      // primary button), `nord9` the quieter interaction, `nord10` the pressed
      // step; a dark `nord0` foreground keeps light-blue fills legible.
      '--dsw-alias-brand-primary': '#88c0d0',
      '--dsw-alias-brand-primary-invert': '#2e3440',
      // The right bar's active-tab caret and the dock hint accent read this one,
      // not `brand-primary` (ui-sidebar-right's own generated token name), so
      // Nord has to name it too or a DeepSeek blue would mark the active tab.
      '--dsw-alias-brand-primary-new-colorprimary-new-color': '#88c0d0',
      '--dsw-alias-brand-text': '#88c0d0',
      '--dsw-alias-link': '#88c0d0',
      '--dsw-alias-button-primary-fill': '#88c0d0',
      '--dsw-alias-button-primary-hover': '#8fbcbb',
      '--dsw-alias-button-primary-dimmed': '#5e81ac',
      '--dsw-alias-button-info-fill': '#81a1c1',
      '--dsw-alias-button-info-hover': '#5e81ac',
      '--dsw-alias-button-contrast-fill': '#eceff4',
      '--dsw-alias-button-elevated-fill': '#4c566a',
      // The floating tool-bar chip (the code block's own toolbar) is a
      // translucent grey by default: the same weight, tinted Polar Night.
      '--dsw-alias-button-tool-bar-fill': '#4c566a80',
      '--dsw-alias-button-tool-bar-hover': '#4c566a99',
      '--dsw-alias-button-floating-fill': '#3b4252',
      '--dsw-alias-button-floating-hover': '#434c5e',
      '--dsw-alias-button-ghost-active-border': '#81a1c1',
      '--dsw-alias-button-ghost-active-fill': '#4c566a',
      '--dsw-alias-button-ghost-active-hover': '#434c5e',
      // The interaction washes and the card borders: the shipped palette uses
      // white alphas on dark, so these are the same weights tinted with Snow
      // Storm instead - the blue cast is what makes them read as Nord.
      '--dsw-alias-interactive-bg-hover': '#d8dee91a',
      '--dsw-alias-interactive-bg-hover-solid': '#434c5e',
      '--dsw-alias-interactive-bg-hover-accent': '#88c0d040',
      '--dsw-alias-interactive-bg-hover-danger': '#bf616a2e',
      '--dsw-alias-interactive-bg-active': '#d8dee926',
      '--dsw-alias-border-inverted': '#d8dee90f',
      '--dsw-alias-border-inverted2': '#d8dee914',
      '--dsw-alias-border-l1': '#d8dee90f',
      '--dsw-alias-border-l2': '#d8dee921',
      '--dsw-alias-border-l2-darkmode-thin': '#d8dee90f',
      '--dsw-alias-border-l3': '#d8dee92e',
      '--dsw-alias-border-l4': '#d8dee938',
      // Aurora: the four states. Tertiary steps are the same hue as a wash, the
      // way the shipped palette uses its darkest static for those slots.
      '--dsw-alias-state-error-primary': '#bf616a',
      '--dsw-alias-state-error-secondary': '#bf616a',
      '--dsw-alias-state-success-primary': '#a3be8c',
      '--dsw-alias-state-success-secondary': '#a3be8c',
      '--dsw-alias-state-success-tertiary': '#a3be8c2e',
      '--dsw-alias-state-warn-primary': '#ebcb8b',
      '--dsw-alias-state-warn-secondary': '#d08770',
      '--dsw-alias-state-warn-label': '#ebcb8b',
      '--dsw-alias-state-warn-tertiary': '#ebcb8b2e',
      '--dsw-alias-state-business-primary': '#81a1c1',
      '--dsw-alias-state-business-tertiary': '#5e81ac',
      // Code: a block sits one step ABOVE the page (`nord1`), its banner and the
      // inline chip one more (`nord2`), so a fence is visible without a border.
      '--dsw-alias-markdown-code-block': '#3b4252',
      '--dsw-alias-markdown-code-block-banner': '#434c5e',
      '--dsw-alias-markdown-code-segment-selected': '#434c5e',
      '--dsw-alias-markdown-code-segment-unselected': '#3b4252',
      '--dsw-alias-markdown-inline-code': '#434c5e',
      '--dsw-alias-markdown-placeholder': '#3b4252',
      '--dsw-alias-markdown-tag': '#434c5e',
      '--dsw-alias-markdown-citation': '#3b4252',
      // Syntax highlighting, on the same rules nord-vim follows: keywords and
      // constants in Frost, strings and comments in Aurora/Snow, functions in
      // `nord8`, punctuation in `nord6`.
      '--shiki-token-keyword': '#81a1c1',
      '--shiki-token-constant': '#b48ead',
      '--shiki-token-string': '#a3be8c',
      '--shiki-token-string-expression': '#a3be8c',
      '--shiki-token-comment': '#81a1c1',
      '--shiki-token-parameter': '#d08770',
      '--shiki-token-function': '#88c0d0',
      '--shiki-token-punctuation': '#eceff4',
      '--shiki-token-link': '#88c0d0',
      // Scrollbars: the shipped pair is bound to the l1/l2 surface tokens, so
      // the thumb is a Polar Night step and its hover the Frost accent.
      '--dsw-alias-scrollbar-bg-l1': '#434c5e',
      '--dsw-alias-scrollbar-bg-l2': '#4c566a',
      '--dsw-alias-scrollbar-hover-l1': '#4c566a',
      '--dsw-alias-scrollbar-hover-l2': '#5e81ac',
    })

    /**
     * MONOKAI (monokai.nl) on the DARK base palette: the classic TextMate theme
     * Wimer Hazenberg wrote for Coda - the near-black warm page (`#272822`), the
     * off-white body (`#f8f8f2`), the pink keywords (`#f92672`), the cyan types
     * (`#66d9ef`), the yellow strings (`#e6db74`), the green functions
     * (`#a6e22e`), the orange parameters (`#fd971f`), the purple constants
     * (`#ae81ff`) and the olive comment grey (`#75715e`), with the theme's own
     * line highlight (`#3e3d32`) and selection (`#49483e`) as the surface steps.
     *
     * Same rules as Nord above: every name is an alias the app already asks for,
     * so the palette reaches the bars, panes, menus, buttons, code blocks,
     * scrollbars, tooltips and the four state colours, and the aliases NOT named
     * here keep their shipped dark value (the scheme-neutral scrims, elevation
     * strokes and shadow scale).
     *
     * Where the classic palette has no second step for a hover or a pressed
     * fill, the step is DERIVED from the palette's own colour rather than
     * invented: the pink lightens to Monokai Pro's `#ff6188` on hover and
     * darkens to `#b31b52` when dimmed, the cyan lifts a fifth toward white for
     * its hover, and the two text tiers between the body and the comment grey
     * are the body darkened 12% (`#dadad5`) and the comment grey lifted halfway
     * back to the body (`#b6b4a8`).
     */
    const MONOKAI_TOKENS = Object.freeze({
      // The surfaces. The page is the classic `#272822`, the raised step is the
      // theme's line highlight (`#3e3d32`) and the selection (`#49483e`) is the
      // highest one - so a menu, a bubble and a selected row read as steps of the
      // same near-black, the way the editor draws them.
      '--dsw-alias-bg-base': '#272822',
      '--dsw-specific-sidebar-fill': '#272822',
      '--dsw-alias-bg-layer-1': '#2f3029',
      '--dsw-alias-bg-layer-2': '#2f3029',
      '--dsw-alias-bg-layer-3': '#3e3d32',
      '--dsw-alias-bg-overlay': '#3e3d32',
      '--dsw-alias-bg-module-platform': '#2f3029',
      '--dsw-alias-bg-multi-select': '#3e3d32',
      '--dsw-alias-bg-skeleton': '#f8f8f214',
      '--dsw-specific-menu': '#3e3d32',
      '--dsw-specific-selector': '#3e3d32',
      '--dsw-specific-bubble': '#2f3029',
      '--dsw-specific-bubble-highlight': '#3e3d32',
      '--dsw-specific-input-major': '#2f3029',
      '--dsw-specific-login-input': '#272822',
      '--dsw-specific-sidebar-nav-item-hover': '#2f3029',
      '--dsw-specific-sidebar-nav-item-active': '#3e3d32',
      '--dsw-specific-sidebar-nav-item-active-accent': '#49483e',
      '--dsw-specific-tip': '#2f3029',
      '--dsw-alias-tooltip-bg': '#3e3d32',
      '--dsw-alias-toast-bg': '#3e3d32',
      // The text ladder: the body is the off-white `#f8f8f2`, the two quieter
      // tiers its 12% darker step and the comment grey lifted halfway back to it,
      // and the quietest is the palette's own `#75715e`.
      '--dsw-alias-label-primary': '#f8f8f2',
      '--dsw-alias-label-primary-bluish': '#f8f8f2',
      '--dsw-alias-label-primary-dimmed': '#dadad5',
      '--dsw-alias-label-primary-inverted': '#272822',
      '--dsw-alias-label-primary-foreground': '#272822',
      '--dsw-alias-label-secondary': '#dadad5',
      '--dsw-alias-label-tertiary': '#b6b4a8',
      '--dsw-alias-label-caption': '#b6b4a8',
      '--dsw-alias-label-dimmed': '#75715e',
      // The accent. Monokai's signature is the pink it paints keywords with, so
      // that is the brand (switches, focus rings, the primary button) and a dark
      // `#272822` foreground keeps the fill legible; links take the cyan the
      // palette paints types with, which reads better than pink for body copy.
      '--dsw-alias-brand-primary': '#f92672',
      '--dsw-alias-brand-primary-invert': '#272822',
      // The right bar's active-tab caret and the dock hint accent read this one,
      // not `brand-primary` (ui-sidebar-right's own generated token name), so
      // Monokai has to name it too or a DeepSeek blue would mark the active tab.
      '--dsw-alias-brand-primary-new-colorprimary-new-color': '#f92672',
      '--dsw-alias-brand-text': '#f92672',
      '--dsw-alias-link': '#66d9ef',
      '--dsw-alias-button-primary-fill': '#f92672',
      '--dsw-alias-button-primary-hover': '#ff6188',
      '--dsw-alias-button-primary-dimmed': '#b31b52',
      '--dsw-alias-button-info-fill': '#66d9ef',
      '--dsw-alias-button-info-hover': '#85e1f2',
      '--dsw-alias-button-contrast-fill': '#f8f8f2',
      '--dsw-alias-button-elevated-fill': '#49483e',
      // The floating tool-bar chip (the code block's own toolbar) is a
      // translucent grey by default: the same weight, tinted with the selection.
      '--dsw-alias-button-tool-bar-fill': '#49483e80',
      '--dsw-alias-button-tool-bar-hover': '#49483e99',
      '--dsw-alias-button-floating-fill': '#3e3d32',
      '--dsw-alias-button-floating-hover': '#49483e',
      '--dsw-alias-button-ghost-active-border': '#66d9ef',
      '--dsw-alias-button-ghost-active-fill': '#49483e',
      '--dsw-alias-button-ghost-active-hover': '#3e3d32',
      // The interaction washes and the card borders: the shipped palette uses
      // white alphas on dark, so these are the same weights tinted with the
      // off-white body instead - the warm cast is what makes them read as Monokai.
      '--dsw-alias-interactive-bg-hover': '#f8f8f21a',
      '--dsw-alias-interactive-bg-hover-solid': '#49483e',
      '--dsw-alias-interactive-bg-hover-accent': '#f9267240',
      '--dsw-alias-interactive-bg-hover-danger': '#f926722e',
      '--dsw-alias-interactive-bg-active': '#f8f8f226',
      '--dsw-alias-border-inverted': '#f8f8f20f',
      '--dsw-alias-border-inverted2': '#f8f8f214',
      '--dsw-alias-border-l1': '#f8f8f20f',
      '--dsw-alias-border-l2': '#f8f8f221',
      '--dsw-alias-border-l2-darkmode-thin': '#f8f8f20f',
      '--dsw-alias-border-l3': '#f8f8f22e',
      '--dsw-alias-border-l4': '#f8f8f238',
      // The four states, in the palette's own language: pink for an error (that
      // is the colour Monokai marks a bad token with), green for success, the
      // yellow/orange pair for a warning and the cyan for business.
      '--dsw-alias-state-error-primary': '#f92672',
      '--dsw-alias-state-error-secondary': '#f92672',
      '--dsw-alias-state-success-primary': '#a6e22e',
      '--dsw-alias-state-success-secondary': '#a6e22e',
      '--dsw-alias-state-success-tertiary': '#a6e22e2e',
      '--dsw-alias-state-warn-primary': '#e6db74',
      '--dsw-alias-state-warn-secondary': '#fd971f',
      '--dsw-alias-state-warn-label': '#e6db74',
      '--dsw-alias-state-warn-tertiary': '#e6db742e',
      '--dsw-alias-state-business-primary': '#66d9ef',
      '--dsw-alias-state-business-tertiary': '#ae81ff',
      // Code: a block sits one step ABOVE the page (the line highlight), its
      // banner and the inline chip one more (the selection), so a fence is
      // visible without a border.
      '--dsw-alias-markdown-code-block': '#3e3d32',
      '--dsw-alias-markdown-code-block-banner': '#49483e',
      '--dsw-alias-markdown-code-segment-selected': '#49483e',
      '--dsw-alias-markdown-code-segment-unselected': '#3e3d32',
      '--dsw-alias-markdown-inline-code': '#49483e',
      '--dsw-alias-markdown-placeholder': '#3e3d32',
      '--dsw-alias-markdown-tag': '#49483e',
      '--dsw-alias-markdown-citation': '#3e3d32',
      // Syntax highlighting: the classic Monokai roles, unchanged - keywords and
      // tags pink, constants purple, strings yellow, comments the olive grey,
      // parameters orange, functions green, punctuation the off-white body.
      '--shiki-token-keyword': '#f92672',
      '--shiki-token-constant': '#ae81ff',
      '--shiki-token-string': '#e6db74',
      '--shiki-token-string-expression': '#e6db74',
      '--shiki-token-comment': '#75715e',
      '--shiki-token-parameter': '#fd971f',
      '--shiki-token-function': '#a6e22e',
      '--shiki-token-punctuation': '#f8f8f2',
      '--shiki-token-link': '#66d9ef',
      // Scrollbars: the shipped pair is bound to the l1/l2 surface tokens, so
      // the thumb is a Monokai surface step and its hover the pink accent.
      '--dsw-alias-scrollbar-bg-l1': '#3e3d32',
      '--dsw-alias-scrollbar-bg-l2': '#49483e',
      '--dsw-alias-scrollbar-hover-l1': '#49483e',
      '--dsw-alias-scrollbar-hover-l2': '#f92672',
    })

    /**
     * HACKER (alpha.19) on the DARK base palette: the phosphor terminal - a
     * near-black page with a green cast, signal-green text and one amber and one
     * cyan accent, the palette a monochrome CRT and a hacker film are both drawn
     * with.
     *
     * Same rules as Nord and Monokai above: every name is an alias the app
     * already asks for, so the palette reaches the bars, panes, menus, buttons,
     * code blocks, scrollbars, tooltips and the four state colours, and the
     * aliases NOT named here keep their shipped dark value (the scheme-neutral
     * scrims, elevation strokes and shadow scale). The 93 names are Monokai's
     * own list, unchanged - the tracked check pins that every registered theme
     * covers the SAME token names, so one theme cannot quietly become a subset.
     *
     * The four surfaces are one near-black and its green-cast steps: the page and
     * the sidebar share `#0a0e0a`, the raised step is `#101710`, the overlay (a
     * menu, a bubble, a code block) is `#162116` and `#1c2c1c` is the highest -
     * the selection, the toolbar and a ghost-active fill. The text ladder is the
     * phosphor white `#d8ffe0`, its 12% darker step, the quiet tier halfway back
     * to the body, and the dimmest is the scrolled-past green `#3f6b4a`.
     *
     * Where the palette has no second step for a hover or a pressed fill, the
     * step is DERIVED from the palette's own colour rather than invented, by the
     * same arithmetic Monokai documents: the signal green lifts a fifth toward
     * white for its hover (`#33ff67`) and darkens 28% when dimmed (`#00b82f`),
     * the cyan lifts the same fifth (`#33e1ff`), the two text tiers between the
     * body and the dim green are the body darkened 12% (`#bee0c5`) and the dim
     * green lifted halfway back to the body (`#8bb595`).
     */
    const HACKER_TOKENS = Object.freeze({
      // The surfaces. The page is a near-black with a green cast, and the ladder
      // above it is the same black raised - so a menu, a bubble and a selected
      // row read as steps of one dark, the way a terminal reads.
      '--dsw-alias-bg-base': '#0a0e0a',
      '--dsw-specific-sidebar-fill': '#0a0e0a',
      '--dsw-alias-bg-layer-1': '#101710',
      '--dsw-alias-bg-layer-2': '#101710',
      '--dsw-alias-bg-layer-3': '#162116',
      '--dsw-alias-bg-overlay': '#162116',
      '--dsw-alias-bg-module-platform': '#101710',
      '--dsw-alias-bg-multi-select': '#162116',
      '--dsw-alias-bg-skeleton': '#d8ffe014',
      '--dsw-specific-menu': '#162116',
      '--dsw-specific-selector': '#162116',
      '--dsw-specific-bubble': '#101710',
      '--dsw-specific-bubble-highlight': '#162116',
      '--dsw-specific-input-major': '#101710',
      '--dsw-specific-login-input': '#0a0e0a',
      '--dsw-specific-sidebar-nav-item-hover': '#101710',
      '--dsw-specific-sidebar-nav-item-active': '#162116',
      '--dsw-specific-sidebar-nav-item-active-accent': '#1c2c1c',
      '--dsw-specific-tip': '#101710',
      '--dsw-alias-tooltip-bg': '#162116',
      '--dsw-alias-toast-bg': '#162116',
      // The text ladder: the phosphor white `#d8ffe0` is the body, the two
      // quieter tiers its 12% darker step and the dim green lifted halfway back
      // to it, and the quietest is the scrolled-past green itself.
      '--dsw-alias-label-primary': '#d8ffe0',
      '--dsw-alias-label-primary-bluish': '#d8ffe0',
      '--dsw-alias-label-primary-dimmed': '#bee0c5',
      '--dsw-alias-label-primary-inverted': '#0a0e0a',
      '--dsw-alias-label-primary-foreground': '#0a0e0a',
      '--dsw-alias-label-secondary': '#bee0c5',
      '--dsw-alias-label-tertiary': '#8bb595',
      '--dsw-alias-label-caption': '#8bb595',
      '--dsw-alias-label-dimmed': '#3f6b4a',
      // The accent. The signal green is the brand (switches, focus rings, the
      // primary button) and the near-black page keeps the fill legible; links
      // take the cyan, which reads better than green for body copy.
      '--dsw-alias-brand-primary': '#00ff41',
      '--dsw-alias-brand-primary-invert': '#0a0e0a',
      // The right bar's active-tab caret and the dock hint accent read this one,
      // not `brand-primary` (ui-sidebar-right's own generated token name), so
      // Hacker has to name it too or a DeepSeek blue would mark the active tab.
      '--dsw-alias-brand-primary-new-colorprimary-new-color': '#00ff41',
      '--dsw-alias-brand-text': '#00ff41',
      '--dsw-alias-link': '#00d9ff',
      '--dsw-alias-button-primary-fill': '#00ff41',
      '--dsw-alias-button-primary-hover': '#33ff67',
      '--dsw-alias-button-primary-dimmed': '#00b82f',
      '--dsw-alias-button-info-fill': '#00d9ff',
      '--dsw-alias-button-info-hover': '#33e1ff',
      '--dsw-alias-button-contrast-fill': '#d8ffe0',
      '--dsw-alias-button-elevated-fill': '#1c2c1c',
      // The floating tool-bar chip (the code block's own toolbar) is a
      // translucent grey by default: the same weight, tinted with the selection.
      '--dsw-alias-button-tool-bar-fill': '#1c2c1c80',
      '--dsw-alias-button-tool-bar-hover': '#1c2c1c99',
      '--dsw-alias-button-floating-fill': '#162116',
      '--dsw-alias-button-floating-hover': '#1c2c1c',
      '--dsw-alias-button-ghost-active-border': '#00d9ff',
      '--dsw-alias-button-ghost-active-fill': '#1c2c1c',
      '--dsw-alias-button-ghost-active-hover': '#162116',
      // The interaction washes and the card borders: the shipped palette uses
      // white alphas on dark, so these are the same weights tinted with the
      // phosphor body instead.
      '--dsw-alias-interactive-bg-hover': '#d8ffe01a',
      '--dsw-alias-interactive-bg-hover-solid': '#1c2c1c',
      '--dsw-alias-interactive-bg-hover-accent': '#00ff4140',
      '--dsw-alias-interactive-bg-hover-danger': '#ff4d4d2e',
      '--dsw-alias-interactive-bg-active': '#d8ffe026',
      '--dsw-alias-border-inverted': '#d8ffe00f',
      '--dsw-alias-border-inverted2': '#d8ffe014',
      '--dsw-alias-border-l1': '#d8ffe00f',
      '--dsw-alias-border-l2': '#d8ffe021',
      '--dsw-alias-border-l2-darkmode-thin': '#d8ffe00f',
      '--dsw-alias-border-l3': '#d8ffe02e',
      '--dsw-alias-border-l4': '#d8ffe038',
      // The four states: green is success (it is the signal), amber the warning
      // a terminal paints a caution in, cyan the business/info step, and a plain
      // red reads as the failure - Monokai's pink would be off-palette here.
      '--dsw-alias-state-error-primary': '#ff4d4d',
      '--dsw-alias-state-error-secondary': '#ff4d4d',
      '--dsw-alias-state-success-primary': '#00ff41',
      '--dsw-alias-state-success-secondary': '#00ff41',
      '--dsw-alias-state-success-tertiary': '#00ff412e',
      '--dsw-alias-state-warn-primary': '#ffb000',
      '--dsw-alias-state-warn-secondary': '#ffd166',
      '--dsw-alias-state-warn-label': '#ffb000',
      '--dsw-alias-state-warn-tertiary': '#ffb0002e',
      '--dsw-alias-state-business-primary': '#00d9ff',
      '--dsw-alias-state-business-tertiary': '#7dd3fc',
      // Code: a block sits one step ABOVE the page, its banner and the inline
      // chip one more, so a fence is visible without a border.
      '--dsw-alias-markdown-code-block': '#162116',
      '--dsw-alias-markdown-code-block-banner': '#1c2c1c',
      '--dsw-alias-markdown-code-segment-selected': '#1c2c1c',
      '--dsw-alias-markdown-code-segment-unselected': '#162116',
      '--dsw-alias-markdown-inline-code': '#1c2c1c',
      '--dsw-alias-markdown-placeholder': '#162116',
      '--dsw-alias-markdown-tag': '#1c2c1c',
      '--dsw-alias-markdown-citation': '#162116',
      // Syntax highlighting: one phosphor terminal's worth of colour - keywords
      // and functions green (the signal, the lighter step), strings and
      // parameters amber/cyan, constants cyan, comments the dim green, and
      // punctuation the phosphor body.
      '--shiki-token-keyword': '#00ff41',
      '--shiki-token-constant': '#00d9ff',
      '--shiki-token-string': '#ffb000',
      '--shiki-token-string-expression': '#ffb000',
      '--shiki-token-comment': '#3f6b4a',
      '--shiki-token-parameter': '#7dd3fc',
      '--shiki-token-function': '#5cff85',
      '--shiki-token-punctuation': '#d8ffe0',
      '--shiki-token-link': '#00d9ff',
      // Scrollbars: the shipped pair is bound to the l1/l2 surface tokens, so
      // the thumb is a Hacker surface step and its hover the signal green.
      '--dsw-alias-scrollbar-bg-l1': '#162116',
      '--dsw-alias-scrollbar-bg-l2': '#1c2c1c',
      '--dsw-alias-scrollbar-hover-l1': '#1c2c1c',
      '--dsw-alias-scrollbar-hover-l2': '#00ff41',
    })

    /**
     * CYBER (alpha.24) on the DARK base palette: the neon city - a near-black
     * page with a BLUE cast, a near-white body and the two neon signals a
     * cyberpunk interface is drawn with, magenta and cyan. It is the second
     * high-contrast programmer palette beside Hacker and is deliberately NOT its
     * palette: Hacker is a phosphor CRT (a green-cast black, green text, amber
     * and cyan accents), Cyber is a night street (blue-cast black, near-white
     * text, magenta brand and cyan link), so the two are told apart by cast,
     * accent hue and the syntax roles the accents take.
     *
     * Same rules as Nord, Monokai and Hacker above: every name is an alias the
     * app already asks for, so the palette reaches the bars, panes, menus,
     * buttons, code blocks, scrollbars, tooltips and the four state colours, and
     * the aliases NOT named here keep their shipped dark value (the
     * scheme-neutral scrims, elevation strokes and shadow scale). The 93 names
     * are Monokai's own list, unchanged - the tracked check pins that every
     * registered theme covers the SAME token names, so one theme cannot quietly
     * become a subset.
     *
     * CONTRAST FIRST, because this is the palette somebody reads code on: the
     * body is `#f0f6ff` on a `#04060d` page (about 19:1), the secondary
     * `#d3d8e0` about 14:1, the tertiary `#9da8c3` about 8.5:1, and only
     * `label-dimmed` - the scrolled-past tier - drops to the slate `#4a5a86`. A
     * syntax colour is never the only signal either: the roles differ in
     * lightness as well as hue (lightness here is WCAG relative luminance).
     *
     * The four surfaces are one near-black and its blue-cast steps: the page and
     * the sidebar share `#04060d`, the raised step is `#0a0f1c`, the overlay (a
     * menu, a bubble, a code block) is `#121a2e` and `#1b2745` is the highest -
     * the selection, the toolbar and a ghost-active fill.
     *
     * Where the palette has no second step for a hover or a pressed fill, the
     * step is DERIVED from the palette's own colour rather than invented, by the
     * same arithmetic Monokai and Hacker document: the magenta lifts a fifth
     * toward white for its hover (`#ff58a0`) and darkens 28% when dimmed
     * (`#b82162`), the cyan lifts the same fifth (`#33eaff`), the two text tiers
     * between the body and the dim slate are the body darkened 12% (`#d3d8e0`)
     * and the slate lifted halfway back to the body (`#9da8c3`).
     */
    const CYBER_TOKENS = Object.freeze({
      // The surfaces. The page is a blue-cast near-black, and the ladder above
      // it is the same black raised - so a menu, a bubble and a selected row
      // read as steps of one dark, the way a night city does.
      '--dsw-alias-bg-base': '#04060d',
      '--dsw-specific-sidebar-fill': '#04060d',
      '--dsw-alias-bg-layer-1': '#0a0f1c',
      '--dsw-alias-bg-layer-2': '#0a0f1c',
      '--dsw-alias-bg-layer-3': '#121a2e',
      '--dsw-alias-bg-overlay': '#121a2e',
      '--dsw-alias-bg-module-platform': '#0a0f1c',
      '--dsw-alias-bg-multi-select': '#121a2e',
      '--dsw-alias-bg-skeleton': '#f0f6ff14',
      '--dsw-specific-menu': '#121a2e',
      '--dsw-specific-selector': '#121a2e',
      '--dsw-specific-bubble': '#0a0f1c',
      '--dsw-specific-bubble-highlight': '#121a2e',
      '--dsw-specific-input-major': '#0a0f1c',
      '--dsw-specific-login-input': '#04060d',
      '--dsw-specific-sidebar-nav-item-hover': '#0a0f1c',
      '--dsw-specific-sidebar-nav-item-active': '#121a2e',
      '--dsw-specific-sidebar-nav-item-active-accent': '#1b2745',
      '--dsw-specific-tip': '#0a0f1c',
      '--dsw-alias-tooltip-bg': '#121a2e',
      '--dsw-alias-toast-bg': '#121a2e',
      // The text ladder: the near-white `#f0f6ff` is the body, the two quieter
      // tiers its 12% darker step and the slate lifted halfway back to it, and
      // the quietest is the slate itself - the only tier under 4.5:1.
      '--dsw-alias-label-primary': '#f0f6ff',
      '--dsw-alias-label-primary-bluish': '#f0f6ff',
      '--dsw-alias-label-primary-dimmed': '#d3d8e0',
      '--dsw-alias-label-primary-inverted': '#04060d',
      '--dsw-alias-label-primary-foreground': '#04060d',
      '--dsw-alias-label-secondary': '#d3d8e0',
      '--dsw-alias-label-tertiary': '#9da8c3',
      '--dsw-alias-label-caption': '#9da8c3',
      '--dsw-alias-label-dimmed': '#4a5a86',
      // The accent. The neon magenta is the brand (switches, focus rings, the
      // primary button) and the near-black page keeps the fill legible; links
      // take the cyan, which reads better than magenta for body copy.
      '--dsw-alias-brand-primary': '#ff2e88',
      '--dsw-alias-brand-primary-invert': '#04060d',
      // The right bar's active-tab caret and the dock hint accent read this one,
      // not `brand-primary` (ui-sidebar-right's own generated token name), so
      // Cyber has to name it too or a DeepSeek blue would mark the active tab.
      '--dsw-alias-brand-primary-new-colorprimary-new-color': '#ff2e88',
      '--dsw-alias-brand-text': '#ff2e88',
      '--dsw-alias-link': '#00e5ff',
      '--dsw-alias-button-primary-fill': '#ff2e88',
      '--dsw-alias-button-primary-hover': '#ff58a0',
      '--dsw-alias-button-primary-dimmed': '#b82162',
      '--dsw-alias-button-info-fill': '#00e5ff',
      '--dsw-alias-button-info-hover': '#33eaff',
      '--dsw-alias-button-contrast-fill': '#f0f6ff',
      '--dsw-alias-button-elevated-fill': '#1b2745',
      // The floating tool-bar chip (the code block's own toolbar) is a
      // translucent grey by default: the same weight, tinted with the selection.
      '--dsw-alias-button-tool-bar-fill': '#1b274580',
      '--dsw-alias-button-tool-bar-hover': '#1b274599',
      '--dsw-alias-button-floating-fill': '#121a2e',
      '--dsw-alias-button-floating-hover': '#1b2745',
      '--dsw-alias-button-ghost-active-border': '#00e5ff',
      '--dsw-alias-button-ghost-active-fill': '#1b2745',
      '--dsw-alias-button-ghost-active-hover': '#121a2e',
      // The interaction washes and the card borders: the shipped palette uses
      // white alphas on dark, so these are the same weights tinted with the
      // near-white body instead.
      '--dsw-alias-interactive-bg-hover': '#f0f6ff1a',
      '--dsw-alias-interactive-bg-hover-solid': '#1b2745',
      '--dsw-alias-interactive-bg-hover-accent': '#ff2e8840',
      '--dsw-alias-interactive-bg-hover-danger': '#ff4d6d2e',
      '--dsw-alias-interactive-bg-active': '#f0f6ff26',
      '--dsw-alias-border-inverted': '#f0f6ff0f',
      '--dsw-alias-border-inverted2': '#f0f6ff14',
      '--dsw-alias-border-l1': '#f0f6ff0f',
      '--dsw-alias-border-l2': '#f0f6ff21',
      '--dsw-alias-border-l2-darkmode-thin': '#f0f6ff0f',
      '--dsw-alias-border-l3': '#f0f6ff2e',
      '--dsw-alias-border-l4': '#f0f6ff38',
      // The four states: a neon red for an error, a green for success, the amber
      // pair for a warning and the cyan for business - the magenta belongs to
      // the brand, so a failure does not wear it.
      '--dsw-alias-state-error-primary': '#ff4d6d',
      '--dsw-alias-state-error-secondary': '#ff4d6d',
      '--dsw-alias-state-success-primary': '#3ddc97',
      '--dsw-alias-state-success-secondary': '#3ddc97',
      '--dsw-alias-state-success-tertiary': '#3ddc972e',
      '--dsw-alias-state-warn-primary': '#ffd54d',
      '--dsw-alias-state-warn-secondary': '#ff9f1c',
      '--dsw-alias-state-warn-label': '#ffd54d',
      '--dsw-alias-state-warn-tertiary': '#ffd54d2e',
      '--dsw-alias-state-business-primary': '#00e5ff',
      '--dsw-alias-state-business-tertiary': '#b388ff',
      // Code: a block sits one step ABOVE the page, its banner and the inline
      // chip one more, so a fence is visible without a border.
      '--dsw-alias-markdown-code-block': '#121a2e',
      '--dsw-alias-markdown-code-block-banner': '#1b2745',
      '--dsw-alias-markdown-code-segment-selected': '#1b2745',
      '--dsw-alias-markdown-code-segment-unselected': '#121a2e',
      '--dsw-alias-markdown-inline-code': '#1b2745',
      '--dsw-alias-markdown-placeholder': '#121a2e',
      '--dsw-alias-markdown-tag': '#1b2745',
      '--dsw-alias-markdown-citation': '#121a2e',
      // Syntax highlighting: the neon roles of a night city - keywords the
      // brand magenta, functions the cyan, constants the violet, strings the
      // amber, parameters the pale cyan, punctuation the near-white body, and
      // comments a slate LIFTED above `label-dimmed` (about 5:1) rather than
      // that dim tier: a comment is code somebody still has to read.
      '--shiki-token-keyword': '#ff2e88',
      '--shiki-token-constant': '#b388ff',
      '--shiki-token-string': '#ffd54d',
      '--shiki-token-string-expression': '#ffd54d',
      '--shiki-token-comment': '#6b7ea8',
      '--shiki-token-parameter': '#7cf0ff',
      '--shiki-token-function': '#00e5ff',
      '--shiki-token-punctuation': '#f0f6ff',
      '--shiki-token-link': '#00e5ff',
      // Scrollbars: the shipped pair is bound to the l1/l2 surface tokens, so
      // the thumb is a Cyber surface step and its hover the magenta brand.
      '--dsw-alias-scrollbar-bg-l1': '#121a2e',
      '--dsw-alias-scrollbar-bg-l2': '#1b2745',
      '--dsw-alias-scrollbar-hover-l1': '#1b2745',
      '--dsw-alias-scrollbar-hover-l2': '#ff2e88',
    })

    /**
     * The themes this package registers, in menu order. Adding one is one entry
     * here plus its copy (`theme.<id>`, in both dictionaries); the registration
     * below is what makes it selectable, and the menu picks it up from the
     * registry without being told about it anywhere else.
     */
    const THEME_EXTENSIONS = Object.freeze([
      Object.freeze({
        id: 'nord',
        label: 'theme.nord',
        colorScheme: 'dark',
        tokens: NORD_TOKENS,
        Icon: IconSnowflakeOutline16,
      }),
      Object.freeze({
        id: 'monokai',
        label: 'theme.monokai',
        colorScheme: 'dark',
        tokens: MONOKAI_TOKENS,
        Icon: IconBracesOutline16,
      }),
      Object.freeze({
        id: 'hacker',
        label: 'theme.hacker',
        colorScheme: 'dark',
        tokens: HACKER_TOKENS,
        Icon: IconTerminalOutline16,
      }),
      Object.freeze({
        id: 'cyber',
        label: 'theme.cyber',
        colorScheme: 'dark',
        tokens: CYBER_TOKENS,
        Icon: IconCircuitOutline16,
      }),
    ])

    /** Theme ids this row has registered and not given back. */
    const REGISTERED_EXTENSIONS = new Set()
    /** Ids another plugin already owns: reported once, not on every retry. */
    const REFUSED_EXTENSIONS = new Set()

    /**
     * Put this pack's themes into the shipped registry.
     *
     * IDEMPOTENT AND RE-ENTRANT. ui-theme may provide its service a tick after
     * this row activates - the same reason the control re-reads its snapshot on
     * the next microtask - so this is called again on that tick and on every
     * `theme/change` while one of our themes is still missing. A profile without
     * ui-theme simply has nothing to register into. An id taken by ANOTHER
     * plugin is REPORTED once and never thrown: one refused theme must not take
     * the header control down with it. The id is claimed BEFORE the service is
     * asked, because `register` publishes synchronously and the re-entrant call
     * that publish makes must not try the same id a second time.
     * @param ctx - the owning client context.
     * @returns whether every theme of this package is registered.
     */
    function registerThemeExtensions(ctx) {
      let service = null
      try {
        const resolved = typeof ctx.get === 'function' ? ctx.get(THEME_SERVICE) : undefined
        if (resolved && typeof resolved.register === 'function' && typeof resolved.setTheme === 'function') service = resolved
      } catch (e) {
        service = null
      }
      if (service === null) return false
      let complete = true
      for (const theme of THEME_EXTENSIONS) {
        if (REGISTERED_EXTENSIONS.has(theme.id)) continue
        if (REFUSED_EXTENSIONS.has(theme.id)) {
          complete = false
          continue
        }
        REGISTERED_EXTENSIONS.add(theme.id)
        let dispose = null
        try {
          dispose = service.register({
            id: theme.id,
            colorScheme: theme.colorScheme,
            tokens: theme.tokens,
          })
        } catch (err) {
          REGISTERED_EXTENSIONS.delete(theme.id)
          REFUSED_EXTENSIONS.add(theme.id)
          complete = false
          ctx.logger?.warn?.(
            '[dsh-themes] the "' + theme.id + '" theme was not registered: ' + (err && err.message ? err.message : err),
          )
          continue
        }
        ctx.effect(
          () => () => {
            REGISTERED_EXTENSIONS.delete(theme.id)
            try {
              if (typeof dispose === 'function') dispose()
            } catch (e) {}
          },
          'dsh-themes: ' + theme.id + ' theme',
        )
      }
      return complete
    }

    // ---------------------------------------------------------------------
    // The Markdown paper: the RENDERED Markdown view stays on the light palette
    // in either appearance.
    //
    // The shipped document preview draws Markdown into a container marked
    // `data-document-markdown` and paints it from the `--dsw-*` tokens. Those
    // tokens are declared on `body` (light) and OVERRIDDEN on
    // `body[data-ds-dark-theme]` (dark), so a subtree cannot un-dark itself by
    // referencing them - it simply inherits the dark values. This builds one
    // rule that re-declares ui-theme's own LIGHT declarations on that container,
    // which turns it into a white page (with a light-palette code block, list
    // marker and link colour) whatever the app theme is.
    //
    // The light layer is READ from the theme plugin's stylesheets - every
    // top-level `:root` / `body` rule that is not the dark one - instead of
    // freezing today's hex values here, so a palette change on a harness bump
    // carries over on its own. If the stylesheets cannot be read, nothing is
    // injected: forcing white without the light tokens would paint light text on
    // a white page, which is worse than leaving the view on the app theme.
    // ---------------------------------------------------------------------
    /** The theme package whose stylesheets declare the palettes. */
    const THEME_PLUGIN_ID = '@deepseek-ai/dsh-client-ui-theme'
    /** The document preview's own marker on the Markdown view root. */
    const MARKDOWN_ATTRIBUTE = 'data-document-markdown'
    /** The paper rule's style-tag identity (idempotent injection). */
    const PAPER_TAG = 'dsh-themes/markdown-paper.css'
    /**
     * The shipped Markdown implementation's registry id. It is the value the
     * preview writes into `data-document-preview` on a document it is rendering
     * with the Markdown body, i.e. the handle this package's chrome override
     * scopes to (and the same constant dsh-editor pins as `MARKDOWN_BODY_KEY`).
     */
    const MARKDOWN_RENDERER_ID = '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/markdown'
    /** The chrome override's style-tag identity (idempotent injection). */
    const CHROME_TAG = 'dsh-themes/markdown-chrome.css'

    /**
     * The custom properties one rule declares, by whichever CSSOM path the
     * engine supports: indexed declarations where custom properties are
     * enumerated (Blink/Gecko today), else the rule's own text.
     * @param rule - a CSSStyleRule.
     * @returns `[name, value]` pairs.
     */
    function ruleDeclarations(rule) {
      const out = []
      const style = rule.style
      if (style && typeof style.length === 'number') {
        for (let i = 0; i < style.length; i++) {
          const name = style[i]
          if (typeof name !== 'string' || name.slice(0, 2) !== '--') continue
          out.push([name, style.getPropertyValue(name)])
        }
      }
      if (out.length === 0 && typeof rule.cssText === 'string') {
        const open = rule.cssText.indexOf('{')
        const text = open < 0 ? '' : rule.cssText.slice(open + 1)
        for (const match of text.matchAll(/(--[a-zA-Z0-9-]+)\s*:\s*([^;}]+)/g)) out.push([match[1], match[2]])
      }
      return out
    }

    /**
     * Collect the light custom properties ui-theme declares: the static palette
     * and the alias layer live in `body`/`:root` rules, and the dark palette in
     * `body[data-ds-dark-theme]` rules that are skipped here.
     * @returns the `name:value` declarations, or `null` when nothing was readable.
     */
    function readLightDeclarations() {
      let sheets = null
      try {
        sheets = document.styleSheets
      } catch (e) {
        return null
      }
      if (!sheets) return null
      const declarations = []
      const seen = new Set()
      for (const sheet of Array.from(sheets)) {
        let owner = ''
        try {
          const node = sheet.ownerNode
          owner = node && node.dataset ? String(node.dataset.plugin || node.dataset.pluginCss || '') : ''
        } catch (e) {
          owner = ''
        }
        // Only the theme package's own sheets carry the palettes.
        if (owner.indexOf(THEME_PLUGIN_ID) !== 0) continue
        let rules = null
        try {
          rules = sheet.cssRules
        } catch (e) {
          continue
        }
        for (const rule of Array.from(rules || [])) {
          const selector = rule && rule.selectorText
          if (typeof selector !== 'string') continue
          const flat = selector.replace(/\s+/g, '')
          if (flat !== ':root' && flat !== 'body' && flat !== 'html,body') continue
          for (const [name, raw] of ruleDeclarations(rule)) {
            const value = typeof raw === 'string' ? raw.trim() : ''
            if (name.slice(0, 2) !== '--' || value === '' || seen.has(name)) continue
            seen.add(name)
            declarations.push(name + ':' + value)
          }
        }
      }
      return declarations.length === 0 ? null : declarations
    }

    /**
     * Install (or refresh) the paper rule. Idempotent: the same tag is reused and
     * only rewritten when the declarations changed.
     * @returns whether the rule is in place.
     */
    function installMarkdownPaper() {
      if (typeof document === 'undefined') return false
      let declarations = null
      try {
        declarations = readLightDeclarations()
      } catch (e) {
        declarations = null
      }
      if (declarations === null) return false
      const paper =
        'body [' +
        MARKDOWN_ATTRIBUTE +
        ']{' +
        declarations.join(';') +
        ';background:#fff;color:var(--dsw-alias-label-primary,#1f1f1f);box-sizing:border-box;min-height:100%;padding:12px 14px}' +
        // The scrollport behind the document joins the page too, so a short
        // document does not sit on the app's dark canvas underneath. Only the
        // Markdown implementation is matched; plain-text and code previews keep
        // the app theme. Where `:has()` is unsupported the whole rule is
        // dropped, and the document itself is still white.
        'body [data-textpreview-body]:has([' +
        MARKDOWN_ATTRIBUTE +
        ']){background:#fff}'
      let tag = null
      try {
        tag = document.querySelector('style[data-plugin-css=' + JSON.stringify(PAPER_TAG) + ']')
      } catch (e) {
        tag = null
      }
      if (!tag) {
        tag = document.createElement('style')
        tag.dataset.plugin = 'dsh-themes'
        tag.dataset.pluginCss = PAPER_TAG
        document.head.appendChild(tag)
      }
      if (tag.textContent !== paper) tag.textContent = paper
      return true
    }

    /**
     * Install the Markdown chrome override (alpha.3). A rendered Markdown page
     * has exactly one viewer, but the shipped preview header builds its viewer
     * menu from every candidate implementation - the Markdown body plus the
     * plain-text fallback - so a Markdown tab offers "Markdown" / "Plain text".
     * On this pack that choice is noise: the editable surface is reached through
     * the **Edit** button the editor's own document body draws on the page, not
     * through a second renderer. The menu is hidden on Markdown tabs and left
     * alone everywhere else (a code/plain-text tab keeps its own menu).
     *
     * Static CSS with no palette dependency, so - unlike the paper - it is
     * installed once and does not need a refresh on `theme/change`. Scoped by
     * the renderer id the preview stamps on the document root.
     * @returns whether the rule is in place.
     */
    function installMarkdownChrome() {
      if (typeof document === 'undefined') return false
      const chrome =
        'body [data-document-preview=' +
        JSON.stringify(MARKDOWN_RENDERER_ID) +
        '] [data-document-viewer-menu]{display:none}'
      let tag = null
      try {
        tag = document.querySelector('style[data-plugin-css=' + JSON.stringify(CHROME_TAG) + ']')
      } catch (e) {
        tag = null
      }
      if (!tag) {
        tag = document.createElement('style')
        tag.dataset.plugin = 'dsh-themes'
        tag.dataset.pluginCss = CHROME_TAG
        document.head.appendChild(tag)
      }
      if (tag.textContent !== chrome) tag.textContent = chrome
      return true
    }

    // ---------------------------------------------------------------------
    // The left column's TOP BAR (alpha.4; whose content is centred on the top
    // row since alpha.27). The frame opens with one band per
    // column, and every column's band ends in the same hairline at y=76: the
    // conversation header is `min-height:76px` with a `.5px`
    // `--dsw-alias-border-l3` bottom border, and the right column's first line
    // is the open tab's own header (the shipped Files tab is 38px tall under
    // the 38px docking strip, which lands on that very same 76px). The left
    // column had neither: its branding row was a vertically centred 60px row
    // (so it ended at 66), and the collapsed rail changed BOTH the root's top
    // padding (6px -> 18px) and that row's height (60px -> 36px) - anything
    // drawn under it moved with the toggle.
    //
    // This gives the branding row the same band, in both rail states, and puts
    // its content in the MIDDLE of the band's top row. The row now spans the
    // band from the frame's top edge - the sidebar's own 6px top padding is
    // dropped and the row grows from 70px to 76px, so the hairline AND
    // everything below it stay exactly where they were (6 + 70 = 0 + 76) - and
    // its 30px content strip (the strip the conversation's own `titleRow`
    // occupies) is centred on the frame's y=20, the middle of the top row: the
    // frame's y=0 down to the mid-band line at y=40 (alpha.25). So the 24px
    // mark runs y=8..32, the wide row's 28px collapse toggle fills y=6..34, the
    // rail's 36px one fills y=2..38, and the product text is centred on the same
    // y=20 the conversation title and the header's own 28px controls are
    // centred on: the top row reads as one line of furniture rather than as
    // four things resting on the rule below it. The hairline stays at y=76
    // whether the rail is open or collapsed.
    //
    // The row's own bottom edge IS the hairline, so the row keeps a bottom
    // margin as the breathing room under it (the core's 8px open, 12px in the
    // rail): with the margin zeroed, "New session" sat flush against the rule.
    //
    // Plain, engine-neutral CSS - no `:has()`, no `corner-shape`, nothing a
    // non-Blink browser would drop - and it holds in either appearance. The
    // selectors are the sidebar module's own hashed class names, pinned to the
    // harness line in `.dsh-version.json`: on a bump that renames them this
    // matches nothing and is a no-op, never a broken layout.
    // ---------------------------------------------------------------------
    /** The top bar override's style-tag identity (idempotent injection). */
    const TOPBAR_TAG = 'dsh-themes/left-topbar.css'

    /**
     * Install the left column's top bar (alpha.4, centred on the top row since
     * alpha.27) and its VN branding (alpha.6).
     * Static CSS with no palette dependency beyond the border token itself, which
     * carries a literal fallback for a profile that never mounts ui-theme - so,
     * like the chrome override, it is installed once and needs no refresh on
     * `theme/change`.
     *
     * **Why the branding is an override and not a slot registration.** The mark
     * and the product name are SLOTS (`sidebar.brand.mark`, `sidebar.brand.name`,
     * both `single`), and the harness fills them from its own
     * `@deepseek-ai/dsh-client-ui-brand-official` plugin. Registering our own
     * occupants would mean fighting that plugin for a single-occupant slot; the
     * row is `aria-hidden` decoration, and this package already owns this exact
     * row (the band above). So the art is hidden and redrawn here, which also
     * covers the layout's OWN fallback (`FishLogo`, used when no brand plugin is
     * mounted at all): the children are hidden whatever they are, rather than
     * assuming an `<svg>` from one particular provider.
     *
     * @returns whether the rule is in place.
     */
    function installLeftTopBar() {
      if (typeof document === 'undefined') return false
      const topBar = [
        // The row opens at the frame's top edge: the sidebar's own 6px top
        // padding is dropped and the row grows to 76px, so the hairline at the
        // row's bottom edge - and everything below it - does not move
        // (6 + 70 = 0 + 76). Scoped away from the desktop shell's own title-bar
        // frame, where the core already owns that strip (a 40px row inside the
        // frame's title-bar padding) and the 6px would only push it down.
        'html:not([data-windows-titlebar]) .hHd-Xa_root{padding-top:0}',
        // The band: 76px from the frame's top edge, ending in the hairline the
        // other two columns draw. `box-sizing` is border-box, so the .5px rule
        // sits inside the 76px. The 5px / 40.5px split leaves a 30px content
        // strip whose centre is the frame's y=20 - the middle of the top row
        // (y=0 to the mid-band line at 40) - and the negative inline margins run
        // the rule to both column edges. The 8px bottom margin is the breathing
        // room the core gave the row (`margin-bottom:8px`): the row's own bottom
        // IS the hairline, so this is the gap under the line, before "New
        // session". `position:relative` is for the MID-BAND rule below, which
        // this row carries as a pseudo-element.
        'html .hHd-Xa_root .hHd-Xa_logoRow{position:relative;height:76px;margin:0 -12px 8px;padding:5px 12px 40.5px 16px;align-items:center;border-bottom:.5px solid var(--dsw-alias-border-l3,rgba(127,127,127,.18))}',
        // The rail's own dress: 10px to bleed past (its root padding), a 36px
        // content strip for the 36px rail toggle centred on that same y=20
        // (y=2..38), and the core's own 12px rail gap under the line.
        'html .hHd-Xa_root.hHd-Xa_collapsed .hHd-Xa_logoRow{margin:0 -10px 12px;padding:2px 10px 37.5px}',
        // THE MID-BAND LINE (alpha.25) - the band's second hairline, at y=40.
        // The row starts at the frame's top edge, so 40px into it is the frame's
        // y=40: the same y the conversation header's own line sits at, which is
        // the whole point of the two rules. It is the same `.5px` border the
        // band's own bottom hairline is, on a zero-height pseudo, so it costs no
        // layout; it clears the content - the 24px mark and product text are
        // centred on y=20 (the mark runs y=8..32) and the wide row's 28px toggle
        // sits at y=6..34, 6px above the line - and it is scoped to the WIDE
        // column because the rail draws one 36px square where the wide row draws
        // a mark, a name and a 28px button: the rail's button fills its whole
        // 36px strip (y=2..38), so a line at 40 would cross it.
        'html .hHd-Xa_root:not(.hHd-Xa_collapsed) .hHd-Xa_logoRow::after{content:"";position:absolute;left:0;right:0;top:40px;height:0;border-top:.5px solid var(--dsw-alias-border-l3,rgba(127,127,127,.18));pointer-events:none}',
        // The VN branding: whatever the mark and the name hold - the shipped
        // wordmark, the fish, or the layout's own fallback label - is hidden, and
        // the disc and the product text are drawn in its place. `!important`
        // because the occupants are React-rendered art this rule must beat.
        'html .hHd-Xa_root .hHd-Xa_brandMark>*,html .hHd-Xa_root .hHd-Xa_brandName>*,html .hHd-Xa_root .hHd-Xa_railMark>*{display:none!important}',
        // The mark: the app icon, in the wide row and in the collapsed rail (which
        // draws the mark alone). `contain` keeps the artwork's own 1px margin, which
        // is what stops an exact-fit, `overflow:hidden` container from shaving the
        // circle's edge.
        'html .hHd-Xa_root .hHd-Xa_brandMark::before,html .hHd-Xa_root .hHd-Xa_railMark::before{content:"";width:24px;height:24px;flex:none;display:block;background:url("' +
          MARK_ICON +
          '") center/contain no-repeat}',
        // The name: the pack's own product text, in the REPOSITORY'S OWN
        // spelling - lowercase and hyphenated, the way the repo and the npm
        // package name it - not the title-case form the draw-strings used
        // through alpha.13.
        'html .hHd-Xa_root .hHd-Xa_brandName::before{content:"vncode"}',
        // ...wearing the CHAT TITLE's type, not the shipped brand name's. The
        // conversation's own title - the current crumb in the header strip this
        // band is levelled with - is `.wSkVaW_crumb` + `.wSkVaW_crumbCurrent` in
        // ui-conversation: 14px / 20px at weight 500. The shipped brand name is
        // 18px / 600 in the same 30px strip, so the two read as different sizes a
        // few pixels apart; this makes the product text the title's size.
        'html .hHd-Xa_root .hHd-Xa_brandName{font-size:14px;font-weight:500;line-height:20px;letter-spacing:0}',
        // The empty conversation's hero - "Into the Unknown" - draws the same whale
        // from its own `single` slot (`conversation.hero.brand.mark`), wrapped the
        // same way in `div[data-slot]`. Same treatment: hide whatever the occupant
        // is (the shipped fish, or the layout's fallback HeroFish) and draw the app
        // icon in its place, sized to sit on the headline's 32px line.
        'html ' + HERO_MARK_SLOT_CLASS + '>*{display:none!important}',
        'html ' +
          HERO_MARK_SLOT_CLASS +
          '::before{content:"";width:' +
          String(HERO_MARK_SIZE) +
          'px;height:' +
          String(HERO_MARK_SIZE) +
          'px;flex:none;display:block;background:url("' +
          MARK_ICON +
          '") center/contain no-repeat}',
      ].join('')
      let tag = null
      try {
        tag = document.querySelector('style[data-plugin-css=' + JSON.stringify(TOPBAR_TAG) + ']')
      } catch (e) {
        tag = null
      }
      if (!tag) {
        tag = document.createElement('style')
        tag.dataset.plugin = 'dsh-themes'
        tag.dataset.pluginCss = TOPBAR_TAG
        document.head.appendChild(tag)
      }
      if (tag.textContent !== topBar) tag.textContent = topBar
      return true
    }

    // ---------------------------------------------------------------------
    // The band's SECOND ROW: Settings | Plugins | Media | Skills | Feedback | Sign in (alpha.35).
    //
    // THE HOLE. The left column's band is 76px (installLeftTopBar): the top 40px
    // carry the mark, the product text and the collapse toggle, the mid-band
    // hairline divides it, and the 36px UNDER that line - the strip the
    // conversation header spends on its own title row - has nothing in it. The
    // shell exposes no slot for that strip: the six holes ui-sidebar declares are
    // the brand mark, the brand name, the toggle badge, the panel-icon list, the
    // workspaces region and the foot, and the two at the top are single-occupant,
    // aria-hidden decoration this package already hides.
    //
    // WHAT THIS DOES. The theme mounts its own strip into that row: SIX icon
    // buttons - Settings, Plugins, Media, Skills, Feedback, Sign in - and each one is
    // the SAME .dst-button the header's controls are (28x28, the same .5px
    // outline, a 15px glyph), so the app has ONE button size rather than a band
    // that invented a second. Each names itself in a tooltip on hover. The strip
    // is a SIBLING of the
    // branded (aria-hidden) identity, so the buttons are IN the accessibility
    // tree, and it is mounted additively: nothing shipped is moved, replaced or
    // wrapped.
    //
    // WHY A MOUNT AND NOT A SLOT. There is no slot to register into (above), and
    // the two that exist at the top are hidden by this package's own rules. The
    // alternative - moving the shell's own DOM with CSS - cannot produce the
    // requested ORDER: the panel list holds Media and Plugins, Settings lives in
    // another container, and the settings container also carries the connection
    // indicator, which would ride up into the band with it.
    //
    // WHAT EACH BUTTON DOES is what the row of the same name does:
    //   - **Settings** clicks the shipped panel's own trigger, scoped to this
    //     column. ui-settings exposes NO service for opening it (the panel is the
    //     seat's own state, opened by its own button, and the `settings.open`
    //     shortcut exposes `resolve` but not `invoke`), so this drives the control
    //     rather than reconstructing its state - the bindings, onboarding and
    //     connection notices all stay the seat's own;
    //   - **Plugins** selects the `plugins` main panel through `ctx.layout`, the
    //     same call the shell's row makes;
    //   - **Media** does the same for `media`, and is only DRAWN when that panel
    //     is registered - a profile without dsh-audio gets two buttons, never a
    //     third that would select a panel nothing occupies.
    //
    // The classes are the package's own `dst-` prefix; the only hashed name is
    // ui-sidebar's `hHd-Xa_` prefix, which every band override here already pins
    // to the harness line (a bump that renames it matches nothing and the strip
    // simply does not mount - the accepted failure mode of every override).
    // ---------------------------------------------------------------------
    /** The strip's mount attribute: the one identity this package's CSS and JS share. */
    const BAND_ACTIONS_ATTR = 'data-dsh-themes-band'
    /** How many animation frames the mount waits for the sidebar (about five). */
    const MOUNT_TRIES = 300
    /**
     * ui-sidebar's hashed class prefix - the same one `installLeftTopBar` and
     * `installSidebarOrder` pin - so the mount finds the band the CSS dresses.
     */
    const SIDEBAR_CLASS = 'hHd-Xa'
    /** The three band glyphs, resolved by name like every other glyph here. */
    const SettingsGlyph = glyphOf(['IconSettingsOutlineRegular', 'IconSettingsOutline16'])
    const PluginsGlyph = glyphOf(['IconPluginPinwheelOutlineRegular', 'IconPluginPinwheelOutline16'])
    const MediaGlyph = glyphOf(['IconPlayOutlineRegular', 'IconPlayOutline16'])
    const SkillsGlyph = glyphOf(['IconSkillOutlineRegular', 'IconSkillOutline16'])
    const FeedbackGlyph = glyphOf(['IconPaperPlaneOutlineRegular', 'IconPaperPlaneOutlineMedium', 'IconSendOutlineRegular'])
    const SignInGlyph = glyphOf(['IconUserOutlineRegular', 'IconUserOutlineMedium'])

    /**
     * Resolve one CLIENT service, or null - never an import and never a hard
     * edge, the same rule the other seats here follow.
     * @param ctx - the owning client context.
     * @param name - the service name (`layout`, `slots`).
     * @returns the service, or null.
     */
    function clientService(ctx, name) {
      try {
        const service = ctx && typeof ctx.get === 'function' ? ctx.get(name) : undefined
        return service === undefined || service === null ? null : service
      } catch (err) {
        return null
      }
    }

    /**
     * The main-panel ids this profile actually declares, read from the same
     * `sidebar.panellist` list the shell draws its rows from.
     * @param ctx - the owning client context.
     * @returns the declared ids (empty when the registry is unavailable).
     */
    function declaredPanels(ctx) {
      try {
        const slots = clientService(ctx, 'slots')
        if (slots === null || typeof slots.entriesOfSlot !== 'function') return []
        return slots
          .entriesOfSlot('sidebar.panellist')
          .map((entry) => (entry && entry.options ? entry.options.id : undefined))
          .filter((id) => typeof id === 'string')
      } catch (err) {
        return []
      }
    }

    /**
     * One band button: the band's own height, the shared glyph size, and the
     * shipped Tooltip carrying the name.
     * @param props - `{ id, label, icon, onSelect }`.
     * @returns the button element.
     */
    function BandAction(props) {
      return h(
        Tooltip,
        { label: props.label, side: 'bottom', delayMs: 300 },
        h(
          'button',
          {
            type: 'button',
            // The SAME class as the header controls: one button size in the app.
            className: 'dst-button',
            'aria-label': props.label,
            'data-dsh-themes-band-action': props.id,
            onClick: props.onSelect,
          },
          h(props.icon, { size: 15 }),
        ),
      )
    }

    /**
     * The strip itself, in the order asked for: Settings, Plugins, Media, Skills.
     * @param props - `{ panels, selectPanel, openSettings, openSkills, openMedia }`.
     * @returns the group element.
     */
    function BandActions(props) {
      const items = [
        { id: 'settings', label: 'Settings', icon: SettingsGlyph, onSelect: props.openSettings },
        {
          id: 'plugins',
          label: 'Plugins',
          icon: PluginsGlyph,
          onSelect: () => props.selectPanel('plugins'),
        },
      ]
      // Only a profile that actually declares the Media panel gets its button.
      // Its own service opens the dialog, so the conversation is not swapped out
      // for the seat underneath (`openMedia` explains the fallback).
      if (props.panels.indexOf('media') !== -1) {
        items.push({
          id: 'media',
          label: 'Media',
          icon: MediaGlyph,
          onSelect: props.openMedia,
        })
      }
      // The fourth element: the Skills browser the header carries, driven through
      // its own control so the dialog keeps the session it was opened for.
      items.push({ id: 'skills', label: 'Skills', icon: SkillsGlyph, onSelect: props.openSkills })
      // Feedback and Sign in, in the same row (alpha.35). Both are rows of the
      // shipped account menu; the band opens that menu and presses the row, so
      // the action (the feedback form with its diagnostics, the sign-in flow) is
      // still the account seat's own and nothing here re-implements it.
      items.push({ id: 'feedback', label: 'Feedback', icon: FeedbackGlyph, onSelect: props.openFeedback })
      items.push({ id: 'signin', label: 'Sign in', icon: SignInGlyph, onSelect: props.openSignIn })
      return h(
        'div',
        { className: 'dst-band', role: 'group', 'aria-label': 'Settings, Plugins, Media, Skills, Feedback, Sign in' },
        items.map((item) => h(BandAction, { key: item.id, ...item })),
      )
    }

    /**
     * Mount the band's action strip and keep it mounted.
     *
     * The mount is idempotent: `ensure` finds the band, re-attaches the host if
     * React replaced the row, and repaints. It is re-run on the panel list (so a
     * profile that mounts dsh-audio after this row paints gains its button) and on
     * the sidebar column's own child list (a remount), never on a timer.
     *
     * @param ctx - the owning client context.
     * @returns the disposer (unmount the React root, remove the host, stop observing).
     */
    function installBandActions(ctx) {
      if (typeof document === 'undefined') return null
      if (reactDom === null || typeof reactDom.createRoot !== 'function') return null
      let host = null
      let reactRoot = null
      let observer = null
      let scheduled = null
      let tries = 0

      const openSettings = () => {
        // The Settings DOOR on the 0.2.2 line is the account menu's own row
        // (`openSettings` is one of the props the account seat hands it). That
        // menu is the "More" block at the foot of the bar, and its Settings row
        // is what a person clicks by hand - so the band presses the same row
        // first. The inline trigger is the fallback: a line that renders the
        // settings seat in the foot (which `whenAccess('settings/describe')`
        // gates) still has it.
        if (openAccountRow(['Settings', '设置'])) return
        try {
          const sidebar = document.querySelector('.' + SIDEBAR_CLASS + '_root')
          if (sidebar === null) return
          // Scoped to the settings area first: the 0.2.2 sidebar carries more
          // than one `aria-haspopup="dialog"`, so a whole-column first match can
          // land on another opener and the button appears dead.
          const area = sidebar.querySelector('.' + SIDEBAR_CLASS + '_settingsArea')
          const trigger = (area === null ? sidebar : area).querySelector('[aria-haspopup="dialog"]')
          if (trigger !== null && typeof trigger.click === 'function') trigger.click()
        } catch (err) {
          /* a shell that moved the trigger keeps a working row and no shortcut */
        }
      }

      /**
       * Press one row of the shipped account menu, which is where Feedback and
       * Sign in live. The trigger and the rows are the account seat's own, so the
       * actions (the feedback form with its diagnostics, the sign-in flow) are
       * unchanged; this only routes the click.
       *
       * A menu that is already open is used as it is - clicking its trigger again
       * would close it - and the row is matched on its visible label because the
       * primitive renders rows with no stable per-row id. Both spellings are
       * listed: the pack ships an English UI, and a Chinese locale would say the
       * same thing in its own words.
       * @param labels - the row labels to try, in order.
       * @returns whether a row (or the menu that carries it) was found.
       */
      const openAccountRow = (labels) => {
        const findRow = () => {
          const rows = Array.from(document.querySelectorAll('[role="menuitem"]'))
          const wanted = labels.map((label) => label.toLowerCase())
          for (const row of rows) {
            const text = String(row.textContent ?? '').trim().toLowerCase()
            if (text !== '' && wanted.some((label) => text.includes(label))) return row
          }
          return null
        }
        try {
          const open = findRow()
          if (open !== null) {
            open.click()
            return true
          }
          const sidebar = document.querySelector('.' + SIDEBAR_CLASS + '_root')
          if (sidebar === null) return false
          const area = sidebar.querySelector('.' + SIDEBAR_CLASS + '_settingsArea')
          const trigger = (area === null ? sidebar : area).querySelector('[aria-haspopup="menu"]')
          if (trigger === null || typeof trigger.click !== 'function') return false
          trigger.click()
          // The menu is portalled on the frame after the click.
          const press = () => {
            const row = findRow()
            if (row !== null) row.click()
          }
          if (typeof requestAnimationFrame === 'function') requestAnimationFrame(press)
          else setTimeout(press, 16)
          return true
        } catch (err) {
          /* a control that moved is not worth an exception in a click handler */
          return false
        }
      }

      const openFeedback = () => openAccountRow(['Feedback', '反馈', '反馈'])
      const openSignIn = () => openAccountRow(['Sign in', 'Sign In', '登录', 'Signin'])

      const openSkills = () => {
        try {
          // The header's own Skills control, which carries the session id the
          // browser resolves its project folder from. Absent in a profile that
          // never mounts dsh-skills - the button then does nothing.
          const button = document.querySelector('[data-dsh-skills="button"]')
          if (button !== null && typeof button.click === 'function') button.click()
        } catch (err) {
          /* a control that moved is not worth an exception in a click handler */
        }
      }

      const selectPanel = (id) => {
        const layout = clientService(ctx, 'layout')
        if (layout === null || typeof layout.selectPanel !== 'function') return
        try {
          layout.selectPanel(id)
        } catch (err) {
          /* an unregistered id is the shell's answer, not an error to surface */
        }
      }

      /**
       * The Media dialog, WITHOUT the panel underneath it.
       *
       * `layout.selectPanel('media')` swaps the main column from the
       * conversation to dsh-audio's seat, and the seat then opens its dialog -
       * a modal button that changes the background on its way in, and can leave
       * it changed. dsh-audio publishes the `media` service for exactly this
       * click, so the band opens the dialog and the chat stays where it is. The
       * fallback is the old path, for a profile running this row against an
       * older audio row.
       */
      const openMedia = () => {
        const media = clientService(ctx, 'media')
        if (media !== null && typeof media.open === 'function') {
          try {
            media.open()
            return
          } catch (err) {
            /* an audio row that refuses its own service falls back below */
          }
        }
        selectPanel('media')
      }

      const paint = () => {
        if (reactRoot === null) return
        reactRoot.render(
          h(BandActions, {
            panels: declaredPanels(ctx),
            selectPanel,
            openSettings,
            openSkills,
            openMedia,
            openFeedback,
            openSignIn,
          }),
        )
      }

      const ensure = () => {
        try {
          const sidebar = document.querySelector('.' + SIDEBAR_CLASS + '_root')
          if (sidebar === null) return
          const row = sidebar.querySelector('.' + SIDEBAR_CLASS + '_logoRow')
          if (row === null) return
          if (host === null) {
            host = document.createElement('div')
            host.setAttribute(BAND_ACTIONS_ATTR, '')
          }
          if (host.parentNode !== row) row.appendChild(host)
          if (reactRoot === null) reactRoot = reactDom.createRoot(host)
          paint()
        } catch (err) {
          /* a band that is not there yet is not a failure */
        }
      }

      const schedule = () => {
        if (scheduled !== null) return
        const run = () => {
          scheduled = null
          ensure()
          // The client activates before the frame's first render, so the band is
          // normally NOT there on the first pass: keep asking for a few seconds
          // (a profile whose sidebar mounts late is not a failure), and attach the
          // remount observer once the strip found its row.
          if (host === null) {
            tries += 1
            if (tries <= MOUNT_TRIES) schedule()
            return
          }
          attachObserver()
        }
        if (typeof requestAnimationFrame === 'function') scheduled = requestAnimationFrame(run)
        else scheduled = setTimeout(run, 16)
      }

      /** Watch the sidebar's own column for a remount - once, and only once. */
      const attachObserver = () => {
        if (observer !== null || typeof MutationObserver !== 'function') return
        try {
          const sidebar = document.querySelector('.' + SIDEBAR_CLASS + '_root')
          const column = sidebar === null ? null : sidebar.parentNode
          if (column === null || column === undefined) return
          observer = new MutationObserver(schedule)
          // The COLUMN's own child list only: a remounted sidebar, not the
          // conversation streaming into a sibling column.
          observer.observe(column, { childList: true })
        } catch (err) {
          /* an environment without MutationObserver just never re-attaches */
        }
      }

      schedule()

      const slots = clientService(ctx, 'slots')
      if (slots !== null && typeof slots.subscribe === 'function') {
        try {
          ctx.effect(() => slots.subscribe('sidebar.panellist', schedule), 'dsh-themes: band actions follow the panel list')
        } catch (err) {
          /* a shell without the subscription keeps the buttons it painted once */
        }
      }

      return () => {
        try {
          if (observer !== null) observer.disconnect()
          if (scheduled !== null) {
            if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(scheduled)
            else clearTimeout(scheduled)
            scheduled = null
          }
          if (reactRoot !== null) reactRoot.unmount()
        } catch (err) {
          /* teardown must not throw into the plugin's dispose path */
        }
        reactRoot = null
        if (host !== null && host.parentNode !== null) host.parentNode.removeChild(host)
        host = null
      }
    }

    // ---------------------------------------------------------------------
    // The global panel rows at the column's FOOT (alpha.22).
    //
    // WHAT THE SHELL DOES. The left column's own order, top to bottom, is the
    // branding row, "New Session", the GLOBAL PANEL ROWS (`sidebar.panellist` -
    // Plugins, and Schedule wherever that row is mounted), the
    // workspaces/sessions browsing region (`sidebar.workspaces`), and the foot
    // (`sidebar.footer.action` plus `sidebar.settings`). So the panel rows sit
    // ABOVE the workspace list, wedged between it and "New Session".
    //
    // WHY IT MOVES. vncode reads that column the other way round. The browsing
    // region is what a person opens the bar FOR, so it belongs at the top under
    // "New Session"; the global panels are navigation to whole PAGES of the app,
    // which belongs down with Settings - Plugins immediately above Settings,
    // where the eye already goes for "the app itself" rather than for a
    // conversation.
    //
    // HOW. `order` on the column's flex children. `SidebarRoot` is a flex column
    // (`flex-direction:column`), so this moves the rows without touching the DOM,
    // re-registering a slot or forking the shell; the region area keeps its
    // `flex:1`, so it still absorbs the slack and the panel rows plus the foot
    // stay pinned to the bottom of the column. A panel's OWN `order` cannot do
    // this - it sorts WITHIN the panel list, which is exactly the list that has
    // to move.
    //
    // WHAT IT COSTS. `order` is visual only, so the Tab walk still reaches
    // Plugins before the workspace list. That is the one thing a CSS reorder
    // cannot fix, and the alternative - a fork of the sidebar shell - is a
    // generated core bundle this pack does not own and has no reason to take.
    // The selectors are three of that module's own hashed class names, pinned to
    // the harness line in `.dsh-version.json` exactly like the top bar above: on
    // a bump that renames them this matches nothing and the shell's own order
    // stands, which is the accepted failure mode of every override here.
    // ---------------------------------------------------------------------
    /** The panel-order override's style-tag identity (idempotent injection). */
    const ORDER_TAG = 'dsh-themes/sidebar-order.css'

    /**
     * Install the global panel rows at the column's foot (alpha.22): the
     * workspaces region takes the slot the panel rows vacate, and Plugins sits
     * immediately above Settings.
     * @returns whether the rules are in place.
     */
    function installSidebarOrder() {
      if (typeof document === 'undefined') return false
      const order = [
        // The browsing region first. It stays the FLEXIBLE child, so the two
        // rows below it are pushed to the foot whatever their height is.
        'html .hHd-Xa_root .hHd-Xa_regionArea{order:1}',
        // The global panel rows: below the region, above the foot.
        'html .hHd-Xa_root .hHd-Xa_panelList{order:2}',
        // The foot (footer actions, then Settings) last, as the shell had it.
        'html .hHd-Xa_root .hHd-Xa_footArea{order:3}',
        // Plugins and Settings are the same KIND of row - one navigation target
        // each, stacked at the foot of the same column - so they have to MEASURE
        // the same, and by the shell's own dress they do not: a panel row is
        // `min-height:36px` with `padding:7px 8px` around a 22px line, while the
        // Settings trigger is `height:42px` with `padding:0 10px 0 8px` inside a
        // row 4px wider than the column (`width:calc(100% + 4px);margin:4px -2px`
        // on `.VOzbGW_triggerRow`). Side by side at the foot, the six missing
        // pixels read as "the Plugins button is smaller". This makes the panel row
        // wear the Settings row's own box, so the two are interchangeable.
        //
        // WIDE ONLY. Every one of those numbers is the wide column's; collapsed,
        // the shell draws both as the same 36px square (`.hHd-Xa_panelRow` and
        // `.VOzbGW_rail`), which is why the rule is scoped to a column that is
        // NOT `hHd-Xa_collapsed`. The panel's own hashed class and the collapsed
        // marker are pinned to the harness line in `.dsh-version.json` exactly
        // like the three rules above: on a bump that renames them this matches
        // nothing and the shell's own sizes stand, which is the accepted failure
        // mode of every override here.
        'html .hHd-Xa_root:not(.hHd-Xa_collapsed) .hHd-Xa_panelList .hHd-Xa_panelRow{height:42px;min-height:42px;width:calc(100% + 4px);margin:4px -2px;padding:0 10px 0 8px;font-size:14px;line-height:22px}',
      ].join('')
      let tag = null
      try {
        tag = document.querySelector('style[data-plugin-css=' + JSON.stringify(ORDER_TAG) + ']')
      } catch (e) {
        tag = null
      }
      if (!tag) {
        tag = document.createElement('style')
        tag.dataset.plugin = 'dsh-themes'
        tag.dataset.pluginCss = ORDER_TAG
        document.head.appendChild(tag)
      }
      if (tag.textContent !== order) tag.textContent = order
      return true
    }

    // ---------------------------------------------------------------------
    // THE BAND LINES (alpha.25) AND THE TOP ROW'S CENTRE (alpha.27).
    //
    // Every column opens with a 76px band that ends in the same `.5px`
    // `--dsw-alias-border-l3` hairline: the conversation header is
    // `min-height:76px` with that bottom border, the left column's branding row
    // is the 76px box this package gives it (the frame's top edge, the
    // sidebar's own 6px top padding dropped), and in
    // the right column every tab's own 38px tool bar draws it under the 38px
    // docking strip. A person reading the frame asked for that SAME hairline a
    // second time, in the MIDDLE of the band, so the band reads as two rows -
    // and, in the right column, for the one tab that has no tool bar to draw it.
    //
    // MEASURED, because the numbers are the whole rule. The line divides each
    // column's band at y=40, so the TOP ROW is the frame's y=0 to y=40 and its
    // middle is y=20: every piece of furniture in the three top rows is centred
    // there, which is what makes them read as one row. Centring it in the last
    // 30px above the rule instead - the strip the conversation's own title row
    // used to define, y=10..40 - is what measures as furniture RESTING on the
    // rule: a 28px control ends 1px above the line with 11px of air over it.
    //
    //  - THE MIDDLE COLUMN. The top row is 40px of band, so the header's own
    //    10px `padding-top` moves into the row it was padding: the header takes
    //    `padding-top:0` and the conversation title row - 28px of controls (this
    //    package's own `.dst-button` and its neighbours) inside a 28px crumb -
    //    takes `min-height:40px`. The row's box is therefore y=0..40 and its
    //    content is centred on y=20, i.e. y=6..34, 6px clear of the line below
    //    and level with the left column's. Nothing below it moves: the row still
    //    ends at y=40, so the tabs row still begins there. The line is given to
    //    the tabs row
    //    without touching its geometry: `margin-top:0` plus `padding-top:10px`
    //    is exactly the 10px of space that margin was, so the tab text does not
    //    move by a pixel, and a zero-height pseudo carrying a `.5px` top border
    //    draws the line on the row's own top edge - the same border the band's
    //    bottom hairline is, so the two weigh the same, and a border on a
    //    zero-height absolutely positioned box costs no layout at all (a
    //    `border-top` on the row itself would have made the header 76.5px and
    //    pushed everything below it down by half a pixel, measured). The negative
    //    inline margins (against the header's own 20px and 28px padding) run the
    //    line to both column edges. A conversation with no tabs renders no
    //    `.wSkVaW_tabs` and the rule is inert there.
    //
    //    THE ONE HEADER THAT KEEPS ITS 10px is the sessionless one (no Session
    //    yet): it renders an EMPTY title row whose whole height IS that padding,
    //    on every platform but the desktop shell's, so both rules above are
    //    scoped away from `.wSkVaW_headerSessionless` and it measures what it
    //    measured before.
    //
    //  - THE LEFT COLUMN. Its mid-band line is the pseudo-element the top-bar
    //    rule above carries, 40px into the 76px row, which starts at the frame's
    //    top edge: 0 + 40 is the same y=40. It clears the content (the 24px mark
    //    and product text are centred on y=20, the mark y=8..32; the wide row's
    //    28px toggle is at y=6..34) and is drawn only in the WIDE column: the
    //    rail draws one
    //    36px square (`.hHd-Xa_collapsed .hHd-Xa_iconButton`) that fills its whole
    //    36px strip, y=2..38, so a line at 40 would cross it.
    //
    //  - THE RIGHT COLUMN. Its band is the same 76px, but its rows do not divide
    //    where the other two columns' do: the tab strip is 38px (28px of tab
    //    chips inside it) and the open tab's own body follows it. The strip's own
    //    padding puts those chips at y=6..34, centred on the same y=20 as the
    //    other two columns' controls, and its 38px total is kept - 6px above the
    //    chips, 4px below them - so the tab body keeps its top. The
    //    line therefore goes on the row BELOW the strip, 2px in, so that it sits
    //    on the frame's y=40 - the SAME y as the middle and left columns' lines,
    //    which is the whole point of the three rules: the tab body's own box
    //    (`.P3OORG_tabBody`, which spans that row on every tab) carries it, and
    //    the band under it then measures 40 + 36 exactly like the other two
    //    columns'. Nothing else moves to get there: the strip keeps its 38px, the
    //    chips their 28px, the body its top, and the line itself is the same
    //    zero-height absolutely positioned border the other two are.
    //
    //    AND THAT ROW IS THE BAR'S SURFACE, on every tab. The right bar is an
    //    OVERLAY on the frame, and the surface that makes it opaque is painted by
    //    the forked bar's own stylesheet on the dock box - so a band the open tab
    //    paints nothing on was a REAL HOLE with the conversation behind it. The
    //    very box that carries the line (`.P3OORG_tabBody`, the one that spans
    //    that row for every tab) is given the surface the dock is given, and the
    //    Start tab's new bar wears it as its border colour, so the row below the
    //    line is the bar rather than a window.
    //
    //    THE ONE TAB WITH NO TOOL BAR is the shipped guide - the Start tab - whose
    //    body is a centred box with no header at all: its content started at y=38
    //    and no line was drawn, so it read higher than every other tab. It is
    //    given the bar it is missing (a top border in the bar's own surface, so
    //    its content starts at y=76 like every other tab's) with the same `.5px`
    //    border on the pseudo whose containing block begins at that border's
    //    bottom edge - y=76, where every other tab's tool bar draws its own.
    //    `box-sizing:border-box` is already the guide's own, so its
    //    `min-height:100%` still fits the pane (measured: 302px of a 302px pane,
    //    before and after).
    //
    // Every line here carries the band token with its literal fallback, so it is
    // one grey line on every palette and on every theme, and every one of them is
    // engine-neutral: no `:has()`, nothing a non-Blink browser would drop past the
    // rule itself.
    //
    // The selectors are hashed class names of the PINNED harness line (the
    // conversation header's tabs row, the branding row, and the guide body inside
    // the pack's own forked right bar) plus the dock's own stable
    // `[data-dockkit-strip]` marker, exactly like the rules above: on a bump
    // that renames them this matches nothing and the frame keeps its shipped
    // dress, which is the accepted failure mode of every override here.
    // ---------------------------------------------------------------------
    /** The band-lines override's style-tag identity (idempotent injection). */
    const BAND_LINES_TAG = 'dsh-themes/band-lines.css'
    /** The band's hairline, as every rule in this package writes it. */
    const BAND_HAIRLINE = 'var(--dsw-alias-border-l3,rgba(127,127,127,.18))'
    /**
     * The bar's own surface, as the right bar's forked stylesheet paints it on
     * the dock (`.P3OORG_panelBody>[data-dockkit-host=dock]`). The literal is the
     * dark palette's own `--dsw-alias-bg-base` (`neutral-bluish-950`), so a
     * profile that never mounts ui-theme still gets a dark bar rather than a hole.
     */
    const BAR_SURFACE = 'var(--dsw-alias-bg-base,#151517)'

    /**
     * Install the band lines (alpha.25) and the top row's centre (alpha.27):
     * the mid-band hairline in the middle column, the top rows of the middle
     * and right columns centred on the same y=20 the left column's is, and the
     * 38px bar the right bar's Start tab was missing. (The left column's half of
     * the mid-band line is the pseudo-element `installLeftTopBar` writes on the
     * branding row.)
     * @returns whether the rules are in place.
     */
    function installBandLines() {
      if (typeof document === 'undefined') return false
      const bandLines = [
        // The middle column's TOP ROW: the header hands its own 10px of
        // `padding-top` to the row it was padding, so the title row becomes the
        // whole 40px band above the line and the 28px controls inside it (and
        // the 28px crumb beside them) centre on the frame's y=20 instead of
        // ending 1px above the rule. The row still ends at y=40 - the tabs row
        // below still begins there - and the sessionless header, whose empty
        // title row IS that 10px of padding, is left out of both rules.
        'html .wSkVaW_header:not(.wSkVaW_headerBlank){padding-top:0}',
        'html .wSkVaW_header:not(.wSkVaW_headerBlank) .wSkVaW_titleRow{min-height:40px}',
        // The middle column: the row keeps exactly the 10px its margin was, and
        // the line is a `.5px` border on a zero-height pseudo at the row's top
        // edge - the band's own weight, no layout, full-bleed.
        'html .wSkVaW_tabs{margin-top:0;margin-left:-20px;margin-right:-28px;padding:10px 28px 0}',
        'html .wSkVaW_tabs::before{content:"";position:absolute;left:0;right:0;top:0;height:0;border-top:.5px solid ' +
          BAND_HAIRLINE +
          '}',
        // The right bar's TOP ROW: the dock strip's own padding centres its 28px
        // chips on the same y=20 the left and middle columns' controls sit on.
        // `[data-dockkit-strip]` is the dock's own marker on that box (the strip
        // the dock measures itself with), not a hashed class. The strip's 38px
        // total is kept - 6px above the chips, 4px below them where its 10px of
        // top padding was - so the tab body below it keeps its top and the y=40
        // line below stays where it is.
        'html [data-dockkit-strip]{padding-top:6px;padding-bottom:4px}',
        // The right bar: the SAME line at the SAME y as the other two columns -
        // the frame's y=40. That band's own rows do not divide at 40 (the tab
        // strip is 38px: 6px of padding above 28px of tab chips, 4px below), so
        // the line is
        // drawn 2px into the row BELOW the strip, on the tab body's own box,
        // which is what spans that row on every tab. Nothing else moves: the strip
        // keeps its 38px, the chips their 28px, the body keeps its top - the line
        // is a zero-height absolutely positioned border, so the band under it
        // measures 40 + 36 exactly like the middle and left columns' bands.
        'html .P3OORG_tabBody{position:relative;background:' + BAR_SURFACE + '}',
        'html .P3OORG_tabBody::before{content:"";position:absolute;left:0;right:0;top:2px;height:0;border-top:.5px solid ' +
          BAND_HAIRLINE +
          '}',
        // The Start tab's missing 38px bar: a top border in that same surface
        // pushes its content down to y=76, and the pseudo sits on the border's
        // bottom edge (its containing block's padding box top) with the same
        // `.5px` border the other tabs' tool bars draw there.
        'html .P3OORG_tabBody .geFEbW_guide{position:relative;border-top:38px solid ' + BAR_SURFACE + '}',
        'html .P3OORG_tabBody .geFEbW_guide::before{content:"";position:absolute;left:0;right:0;top:0;height:0;border-top:.5px solid ' +
          BAND_HAIRLINE +
          '}',
      ].join('')
      let tag = null
      try {
        tag = document.querySelector('style[data-plugin-css=' + JSON.stringify(BAND_LINES_TAG) + ']')
      } catch (e) {
        tag = null
      }
      if (!tag) {
        tag = document.createElement('style')
        tag.dataset.plugin = 'dsh-themes'
        tag.dataset.pluginCss = BAND_LINES_TAG
        document.head.appendChild(tag)
      }
      if (tag.textContent !== bandLines) tag.textContent = bandLines
      return true
    }

    // ---------------------------------------------------------------------
    // The header's icon-button RING (alpha.9).
    //
    // The conversation header's icon buttons read as one group, and the pack's
    // own controls draw that group's dress themselves: the command-bar control
    // (`.dsc-btn`) wears a `.5px` round outline, the Themes control now wears the
    // same one, and the Session-log download seat does too. The ONE control on
    // that bar that could not be given it where it lives is the right bar's own
    // collapse/expand toggle in the header corner: it is the pack's forked right
    // bar's button (a GENERATED bundle), and its shipped dress is a bare 28px
    // disc with no outline. Rather than edit a generated file, this one rule
    // gives it the same ring.
    //
    // The selector is the conversation header's own STABLE marker - the corner
    // element carries `data-conversation-header-corner` (ui-conversation), not a
    // hashed class - so it survives a class-name churn on a harness bump. The
    // corner is a `single` slot, so this cannot leak onto other controls by
    // accident; `box-sizing:border-box` keeps the box exactly 28px, which matters
    // because the toggle's own rule does not set it.
    //
    // Static CSS with no palette dependency beyond the border token, which
    // carries a literal fallback - like the top bar above, it is installed once.
    // ---------------------------------------------------------------------
    /** The header ring override's style-tag identity (idempotent injection). */
    const RING_TAG = 'dsh-themes/header-ring.css'

    /**
     * Install the header icon-button ring override (alpha.9).
     * @returns whether the rule is in place.
     */
    function installHeaderRing() {
      if (typeof document === 'undefined') return false
      const ring =
        'html [data-conversation-header-corner] button{border:.5px solid var(--dsw-alias-border-l3,rgba(127,127,127,.3));border-radius:28px;box-sizing:border-box}'
      let tag = null
      try {
        tag = document.querySelector('style[data-plugin-css=' + JSON.stringify(RING_TAG) + ']')
      } catch (e) {
        tag = null
      }
      if (!tag) {
        tag = document.createElement('style')
        tag.dataset.plugin = 'dsh-themes'
        tag.dataset.pluginCss = RING_TAG
        document.head.appendChild(tag)
      }
      if (tag.textContent !== ring) tag.textContent = ring
      return true
    }

    // ---------------------------------------------------------------------
    // The account menu's **Feedback** item (alpha.21).
    //
    // WHAT IT IS. The left bar's account menu (the avatar / "More" trigger in the
    // sidebar footer) carries exactly three rows: Settings, **Feedback**, and
    // Sign out / Sign in. The middle one is labelled `contactUs` - "Feedback" in
    // English, "意见反馈" in Chinese - and its one job is to open a form in a NEW
    // window: `https://trtgsjkv6r.feishu.cn/share/base/form/shrcnlCoGElW7MQznGy9r3YYXcg`,
    // built by @deepseek-ai/dsh-client-ui-settings-account's `contactUrl()`, which
    // appends `uid`, `source`, the harness version, the locale, the screen size and
    // the device info as query parameters. vncode is its own product and its owner
    // does not want its users' feedback (or their uid and machine details) sent to
    // a third party, so the row goes.
    //
    // WHY CSS AND NOT A ROW DISABLE. There is no row to disable: the item is
    // hardcoded in that package's `AccountMenu` and registered into the
    // `settings.launcher` slot as a whole, so the only ways to remove ONE row are
    // to fork the entire account bundle (4.5k lines: sign-in, sign-out, quota
    // notices, billing pages, onboarding) or to hide the row. This is the same
    // treatment the top bar and the branding already get from this package: one
    // rule over a shipped control, no fork, no core file touched.
    //
    // THE SELECTOR is pinned on things that do not move with a rebuild. The
    // primitive renders every menu row as `<div class="itemWrap"><button
    // role="menuitem">…` and carries NO id or data attribute for the row - the
    // item's own `id` ("contact") lives only in React - so the handle is the
    // ICON's artwork: the paper-plane path data (`d="M4.74024 9.11029…"`) that
    // this one row draws. That path comes from the design asset rather than from
    // the CSS module, so it survives the hashed class names the rest of the pack's
    // overrides have to pin. Both the row's wrapper and its button are hidden: on
    // a primitive that stops wrapping rows, the second rule still lands.
    //
    // WHAT ELSE THAT SELECTOR COULD MATCH, and why nothing does: the same artwork
    // is used by the `/feedback` COMMAND's menu glyph (that command is disabled
    // with the rest of the feedback surface - see dsh-vn-master), by the chat's
    // turn-trigger notice for an agent-initiated turn (not a `role="menuitem"`,
    // and not inside a `role="menu"`), and by the Session-export header button
    // (also not a menu row). Hiding a stray command row would be harmless anyway;
    // hiding the trigger notice or the export button would not, and neither can
    // match.
    //
    // WHY HIDING IS ENOUGH. The rows are reachable only through the menu's own
    // keyboard walk, which collects `button:not(:disabled)` and moves its index -
    // a `display:none` row cannot take focus (so it cannot be clicked or activated
    // from the keyboard) while the walk still advances past it, leaving Settings
    // and Sign out reachable with ArrowDown as before. The Menu's pointer path is
    // the button itself, so there is nothing to press.
    //
    // WHAT THIS DOES NOT DO. It cannot stop the URL being OPENED if the row ever
    // comes back - on a harness bump that redraws the paper-plane artwork this
    // rule matches nothing and the item returns. That is the accepted failure mode
    // of every override in this package (the top bar and the branding pins say the
    // same thing), and the alternative was rejected on purpose: setting the row's
    // `contactFormUrl` from the pack's master layer would be a guard that
    // evaporates, because a row with `volatile` fields has its WHOLE config
    // replaced by the next volatile write from a settings form.
    // ---------------------------------------------------------------------
    /** The account-menu override's style-tag identity (idempotent injection). */
    const ACCOUNT_TAG = 'dsh-themes/account-menu.css'
    /**
     * The prefix of the shipped paper-plane icon's path data, which is what
     * identifies the Feedback row (see the block above).
     */
    const PAPER_PLANE_PATH = 'M4.74024 9.11029'
    /**
     * The same glyph's sprite id in the 0.3 line: product icons render as
     * `<svg data-icon="dsw-icon-..."><use ...></svg>` instead of inlining the
     * path, so the row is matched by the icon's own marker as well.
     */
    const PAPER_PLANE_ICON = 'dsw-icon-paper-plane-outline-regular'

    /**
     * Install the account-menu override (alpha.21): the shipped **Feedback** row
     * is hidden, so nothing in the app opens the external feedback form.
     * @returns whether the rule is in place.
     */
    function installAccountMenu() {
      if (typeof document === 'undefined') return false
      const iconPath = 'svg path[d^="' + PAPER_PLANE_PATH + '"]'
      const iconSprite = 'svg[data-icon="' + PAPER_PLANE_ICON + '"]'
      const accountMenu =
        '[role="menu"]>div:has(>button[role="menuitem"] ' +
        iconPath +
        '),[role="menu"]>div:has(>button[role="menuitem"] ' +
        iconSprite +
        '){display:none}[role="menu"] button[role="menuitem"]:has(' +
        iconPath +
        '),[role="menu"] button[role="menuitem"]:has(' +
        iconSprite +
        '){display:none}'
      let tag = null
      try {
        tag = document.querySelector('style[data-plugin-css=' + JSON.stringify(ACCOUNT_TAG) + ']')
      } catch (e) {
        tag = null
      }
      if (!tag) {
        tag = document.createElement('style')
        tag.dataset.plugin = 'dsh-themes'
        tag.dataset.pluginCss = ACCOUNT_TAG
        document.head.appendChild(tag)
      }
      if (tag.textContent !== accountMenu) tag.textContent = accountMenu
      return true
    }

    /**
     * The shipped Session-header menu contributes two export entries: Copy
     * Session as Markdown and Download session log. Both are replaced here:
     * Download already has its own header icon, and Copy now does too. The
     * context-menu registry has no removal API, so the rows are hidden in the
     * opened menu by their localized label; every language the shipped
     * package ships is listed, and the attribute is only the bookkeeping mark.
     */
    const SESSION_MENU_EXPORT_LABELS = new Set([
      "复制会话为 Markdown",
      "下载 Session 日志",
      "Copy Session as Markdown",
      "Download session log",
      "セッションを Markdown としてコピー",
      "セッションログをダウンロード",
      "Copiar sesión como Markdown",
      "Descargar registro de sesión",
      "Copier la session sous Markdown",
      "Télécharger le journal de session",
      "Kopieren Sie die Sitzung als Markdown",
      "Sitzungsprotokoll herunterladen",
      "Скопировать сеанс как Markdown",
      "Скачать журнал сеанса",
      "Copiar sessão como Markdown",
      "Baixar registro da sessão",
    ])

    /** Hide the two shipped Session-menu export rows once the menu paints. */
    function installSessionMenu() {
      if (typeof document === 'undefined' || typeof MutationObserver !== 'function') return () => {}
      const trim = () => {
        for (const button of document.querySelectorAll('[role="menu"] button[role="menuitem"]')) {
          const label = String(button.textContent ?? '').replace(/\s+/g, ' ').trim()
          if (!SESSION_MENU_EXPORT_LABELS.has(label)) continue
          button.hidden = true
          button.style.setProperty('display', 'none', 'important')
        }
      }
      const observer = new MutationObserver(trim)
      observer.observe(document.documentElement ?? document, { childList: true, subtree: true })
      trim()
      return () => observer.disconnect()
    }

    // ---------------------------------------------------------------------
    // The right bar's outer resize seam, under a page zoom (alpha.16), and the
    // FULLSCREEN panel's width, under the same zoom (alpha.22).
    //
    // THE BUG. `zoom` on <html> divides the initial containing block, so the
    // frame's `getBoundingClientRect().width` reports the SCALED width while
    // `offsetWidth` - and every `left` the frame writes on a child - is in
    // layout pixels. The frame solves its three columns from the measured rect
    // and then places the right bar's outer seam with
    // `left: viewport - rightbar`, which is the one place the two spaces meet.
    // At 100% they are the same number and nothing shows; the moment the
    // page-zoom control writes a level the seam slides towards the middle of the
    // conversation - at 80% on a 1440px frame it sat 288px left of the right
    // column's edge, so the bar could no longer be dragged at all, while the
    // LEFT bar's seam stayed exactly where it belongs (its `left` is a
    // layout-pixel width, with no measurement folding into it).
    //
    // THE FIRST FIX ANCHORED THE WRONG BOX, and this is the correction
    // (alpha.28). Alpha.16 stopped deriving the seam from the measured rect and
    // derived it from the LAYOUT - but from the COLUMN's left edge. That is
    // only the same place as the visible seam while the panel and the track
    // agree, and at a zoom they do not: the solve reads a scaled rect, so it
    // returns a DIFFERENT width from the one the grid track resolves to in
    // layout pixels. Measured in a real browser on a 1440px frame at 90% (the
    // level this machine runs): the grid track takes 648 layout px, the solve
    // returns 616, and the panel is drawn 616 wide against the frame's right
    // edge. So the seam is at x=824, the track starts at x=792, and the frame's
    // own inline `left` says x=680 - three answers, and the handle sat on the
    // middle one. That reads exactly as the report: the visible seam line is
    // OFFSET FROM THE BAR'S EDGE in some views, and the bar has to be
    // repositioned by hand. At 125% the same three numbers separate further.
    //
    // THE CORRECTION anchors the seam to the PANEL - the box that actually
    // draws it (its `right:0` plus its inline width) - instead of to the column.
    // Then the grab zone is the visible edge BY CONSTRUCTION, whatever the
    // frame's own arithmetic says, at every level: measured against the same
    // replica at 90% and at 125%, the handle's centre and the panel's left edge
    // agree to 0.00px, where the column anchor was 32px (90%) and the inline
    // `left` 144px (90%) away.
    //
    // WHY THE `:has()` GUARD. `anchor()` against a name nothing defined is
    // invalid at computed-value time, and `left` then falls back to `auto` - the
    // handle would jump to its static position instead of the inline one. So
    // the name is only declared while the open panel exists, and the handle rule
    // is only active for a column that HAS one: with no panel the frame's own
    // inline `left` keeps governing, which is the behaviour of before.
    //
    // WHY CSS AND NOT A FORK. ui-layout is core, and the pack forks a core
    // bundle only to own a surface it replaces. This is dress: one rule that
    // holds one core edge in place, the same shape as the header-ring override
    // above. It is also INERT at the resting level - every rule is gated on the
    // root marker, so a page nobody has zoomed keeps the frame's own inline
    // `left` untouched - and a browser without anchor positioning drops the
    // declarations and leaves exactly the behaviour of today.
    // ---------------------------------------------------------------------
    /** The seam override's style-tag identity (idempotent injection). */
    const SEAM_TAG = 'dsh-themes/zoom-seam.css'

    /**
     * Install the right-bar seam override (alpha.16, corrected alpha.28) and the
     * fullscreen panel's width repair (alpha.22).
     * @returns whether the rule is in place.
     */
    function installZoomSeam() {
      if (typeof document === 'undefined') return false
      const seam =
        // The anchor is the OPEN PANEL (one element, the box that draws the
        // seam), and it is only named while it exists - see the guard above.
        'html[' +
        ZOOM_MARKER +
        '] [data-sidebar-right-panel][data-sidebar-right-open]{anchor-name:--dsh-themes-rightbar-seam}' +
        'html[' +
        ZOOM_MARKER +
        '] [data-rightbar-col]:has([data-sidebar-right-panel][data-sidebar-right-open])~[data-side="rightbar"]{left:anchor(--dsh-themes-rightbar-seam left)!important}' +
        // THE FULLSCREEN PANEL'S WIDTH (alpha.22 again, and the SAME root cause
        // one box over). The forked right bar sizes the fullscreen panel with
        // ONE INLINE DECLARATION - `width:100vw` - and a viewport unit is NOT
        // zoom-adjusted: CSS `zoom` multiplies the used value of a LENGTH, and
        // the spec exempts only `auto` and `<percentage>`. So the frame (which
        // stretches by percentage and therefore IS the app viewport at every
        // level) and the panel disagree by exactly the zoom factor: at the 90%
        // this machine runs, a fullscreen panel painted at 90% of the viewport
        // and, anchored `right:0`, left a 10% strip of the left bar uncovered.
        // The repair hands the panel a PERCENTAGE instead: while a fullscreen
        // panel exists the column stops being the panel's containing block
        // (`position:static`), so the panel resolves against the frame - the one
        // box measured to be the whole app viewport at any zoom - and `100%` is
        // exactly the width asked for. `!important` is required because the
        // component writes its width INLINE. `top:0;bottom:0` already give the
        // full height, so nothing else is needed, and the shipped
        // `[data-windows-titlebar]` max-width (if a desktop shell ever sets that
        // attribute) still wins, because `max-width` beats `width`.
        //
        // Both rules are GATED ON THE ZOOM MARKER, like the seam above: at the
        // resting level `100vw` and the frame agree to the pixel, so a page
        // nobody has zoomed keeps the fork's own geometry untouched. (The
        // tracked check counts the marker occurrences, so a rule added here
        // without the gate fails there rather than quietly changing a page at
        // 100%.)
        //
        // The `:has()` is scoped to the FULLSCREEN state on purpose. A blanket
        // `[data-rightbar-col]{position:static}` would move the PUSH-mode panel
        // out of the column too - and dsh-cmdbar shortens that column while
        // the command dock is open precisely so the panel's absolute box sits
        // inside the shortened column. In fullscreen the dock yields instead
        // (it skips its inset while `data-rightbar-fullscreen` is set), so the
        // two never meet.
        'html[' +
        ZOOM_MARKER +
        '] [data-rightbar-col]:has([data-sidebar-right-panel=fullscreen]){position:static}' +
        'html[' +
        ZOOM_MARKER +
        '] [data-sidebar-right-panel=fullscreen]{width:100%!important}'
      let tag = null
      try {
        tag = document.querySelector('style[data-plugin-css=' + JSON.stringify(SEAM_TAG) + ']')
      } catch (e) {
        tag = null
      }
      if (!tag) {
        tag = document.createElement('style')
        tag.dataset.plugin = 'dsh-themes'
        tag.dataset.pluginCss = SEAM_TAG
        document.head.appendChild(tag)
      }
      if (tag.textContent !== seam) tag.textContent = seam
      return true
    }

    // ---------------------------------------------------------------------
    // The theme snapshot as a `useSyncExternalStore` source: the service's own
    // snapshot object (stable until it changes) with a fallback, refreshed by
    // the service's `theme/change` event and once more after boot, in case
    // ui-theme provides the service a tick after this row activates.
    // ---------------------------------------------------------------------
    /**
     * @param ctx - the owning client context.
     * @returns `{ getSnapshot, getServerSnapshot, subscribe, refresh, adopt }`.
     */
    function createThemeState(ctx) {
      let snapshot = null
      const listeners = new Set()

      function serviceNow() {
        try {
          const service = ctx.get ? ctx.get(THEME_SERVICE) : undefined
          return service && typeof service.setTheme === 'function' ? service : null
        } catch (e) {
          return null
        }
      }

      function resolve() {
        try {
          const service = serviceNow()
          const value = service && typeof service.getTheme === 'function' ? service.getTheme() : null
          if (value && typeof value.preference === 'string') return value
        } catch (e) {}
        return UNKNOWN_SNAPSHOT
      }

      function publish(next) {
        const settled = next && typeof next.preference === 'string' ? next : UNKNOWN_SNAPSHOT
        if (snapshot !== null && settled.preference === snapshot.preference && settled.revision === snapshot.revision) {
          return
        }
        snapshot = settled
        for (const listener of [...listeners]) {
          try {
            listener()
          } catch (e) {
            /* a throwing subscriber must not break the others */
          }
        }
      }

      return {
        getSnapshot() {
          if (snapshot === null) snapshot = resolve()
          return snapshot
        },
        getServerSnapshot() {
          return UNKNOWN_SNAPSHOT
        },
        subscribe(listener) {
          listeners.add(listener)
          return () => {
            listeners.delete(listener)
          }
        },
        /** Re-read the service (a change event, or the service arriving late). */
        refresh() {
          publish(resolve())
        },
        /** Adopt the snapshot a change event carried. */
        adopt(value) {
          publish(value)
        },
        /** Whether the service this control needs is mounted. */
        available() {
          return serviceNow() !== null
        },
        /** The only preference write entry: ui-theme's own `setTheme`. */
        setTheme(id) {
          const service = serviceNow()
          if (!service) throw new Error('the theme service is unavailable')
          service.setTheme(id)
          // Read the accepted value back: ui-theme publishes synchronously, and
          // its `theme/change` event (adopted above) carries the same snapshot.
          publish(resolve())
        },
      }
    }

    // ---------------------------------------------------------------------
    // The control
    // ---------------------------------------------------------------------
    /**
     * One menu entry's copy and glyph, by theme id.
     *
     * The shipped three keep their own words and icons; an extension theme
     * carries its own (Nord: `theme.nord` and the snowflake; Monokai:
     * `theme.monokai` and the braces; Hacker: `theme.hacker` and the prompt;
     * Cyber: `theme.cyber` and the chip);
     * and a theme some OTHER plugin registered -
     * a valid case, the registry is shared - is named by its id and wears the
     * generic appearance mark rather than a glyph this package would be
     * inventing for it.
     * @param id - a theme id, or the `system` preference.
     * @returns `{ id, label, Icon }`, where `label` is a locale key or `null`.
     */
    function themeMeta(id) {
      const known = PREFERENCES.find((item) => item.id === id) || THEME_EXTENSIONS.find((item) => item.id === id)
      if (known) return known
      return { id: id, label: null, Icon: IconThemeOutline16 }
    }

    /**
     * The menu's entries, in the shipped registry's own order.
     *
     * `snapshot.themes` IS the registry's list - the built-in `light` / `dark`
     * pair first, every registered theme after it - so a theme this package
     * registers (or another plugin does) shows up in the menu by existing. The
     * `system` preference is not a theme and, as before alpha.12, is appended
     * last. A snapshot with no `themes` (a stand-in, or a service from an older
     * line) falls back to the built-in pair, so the menu is never empty.
     * @param snapshot - the theme snapshot the control is rendering.
     * @returns the entries to draw, with `system` last.
     */
    function themeMenuEntries(snapshot) {
      const registered = snapshot && Array.isArray(snapshot.themes) ? snapshot.themes : null
      const ids = []
      if (registered === null) {
        ids.push('light', 'dark')
      } else {
        for (const theme of registered) {
          const id = theme && typeof theme.id === 'string' ? theme.id : null
          if (id === null || id === 'system' || ids.indexOf(id) !== -1) continue
          ids.push(id)
        }
        if (ids.length === 0) ids.push('light', 'dark')
      }
      return ids.map(themeMeta).concat([themeMeta('system')])
    }

    /**
     * The header button and its menu.
     *
     * The glyph is the STATIC appearance mark (alpha.12): it used to be the
     * active preference's own icon, which meant a sun/moon/display in one place
     * and nothing to draw once a registered theme became selectable. The menu -
     * and the tooltip, which names the active theme - carry the choice instead.
     */
    function ThemesAction(props) {
      const t = props.t
      const state = props.themeState
      const current = React.useSyncExternalStore(state.subscribe, state.getSnapshot, state.getServerSnapshot)
      const [open, setOpen] = React.useState(false)
      const available = state.available()
      const preference = current && typeof current.preference === 'string' ? current.preference : 'system'
      const entries = themeMenuEntries(current)
      const active = themeMeta(preference)
      const activeName = active.label === null ? preference : t(active.label)
      const label = available ? t('theme.current', { name: activeName }) : t('theme.unavailable')
      const items = entries.map((item) => ({
        id: item.id,
        label: item.label === null ? item.id : t(item.label),
        icon: h(item.Icon, { size: 16 }),
      }))
      return h(
        Menu,
        {
          open: open && available,
          align: 'end',
          dense: true,
          selection: 'fill',
          onClose: () => setOpen(false),
          items: items,
          selectedId: preference,
          onSelect: (id) => {
            setOpen(false)
            try {
              // An extension theme becomes a DESIRED STATE this control keeps in
              // force (ui-theme will re-adopt its durable built-in the next time
              // the settings document moves, and `reconcileTheme` puts this back);
              // a built-in is ui-theme's own to persist, so choosing one only has
              // to stop wanting an extension and clear the remembered id.
              if (THEME_EXTENSIONS.some((item) => item.id === id)) chooseExtensionTheme(state, id)
              else chooseBuiltInTheme(state, id)
            } catch (err) {
              // eslint-disable-next-line no-console
              console.warn('[dsh-themes] could not switch the theme', err && err.message ? err.message : err)
            }
          },
          anchor: h(
            'div',
            { className: 'dst-slot' },
            h(
              Tooltip,
              { label: label, side: 'bottom' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'dst-button',
                  'data-theme-preference': preference,
                  'aria-label': label,
                  'aria-haspopup': 'menu',
                  'aria-expanded': open && available,
                  disabled: !available,
                  // A disabled control fires no pointer events for the custom
                  // tooltip, so the native one carries the reason.
                  title: available ? undefined : label,
                  onClick: () => {
                    if (!available) return
                    setOpen((value) => !value)
                  },
                },
                // The static appearance mark: this button is "the theme", not
                // "the sun" or "the moon" (see the extensions section above).
                h(IconThemeOutline16, { size: 16 }),
              ),
            ),
          ),
        },
      )
    }

    // ---------------------------------------------------------------------
    // The Session-log download seat (alpha.9).
    //
    // The shipped `@deepseek-ai/dsh-session-log-export` browser half put a
    // three-dot "more actions" button into this same utilities list whose menu
    // held exactly ONE item, "Download session log" - one click to open a menu, a
    // second to pick the only thing in it. This package takes the seat and draws
    // the download glyph on it: one click, and the export starts.
    //
    // HOW THE SEAT IS TAKEN. `conversation.session.header.utilities` is a LIST
    // slot, and a list slot renders the LOWEST priority registration for a given
    // occupant `id` (the slot system's own shadowing rule - the same one
    // dsh-editor uses for the rendered Markdown body). Registering the SHIPPED
    // occupant's id at `priority: -10`, one below its default `0`, therefore makes
    // this component the rendered one and leaves the shipped registration in the
    // registry, unrendered. Nothing is hidden with CSS, nothing shipped is
    // disabled and no DOM is touched.
    //
    // WHY THE SHIPPED ROW STAYS MOUNTED. The export is NOT reimplemented here. The
    // shipped row is dual-face: its HOST half owns the authenticated
    // `/api/session.export` stream and the `/export` slash command, and its
    // browser half publishes the `sessionLogDownload` controller - a
    // one-export-per-Session state machine that HEADs the export URL, hands the
    // browser its own download, and publishes preparing / success / error state.
    // This control resolves that controller lazily and calls it, so the header
    // button and `/export` stay ONE implementation with ONE busy state; a profile
    // without the service renders the button disabled rather than pretending.
    //
    // THE FEEDBACK IS PART OF THE SEAT. The shipped seat also rendered the
    // export's preparing / success / error dialog, and shadowing the seat takes
    // that dialog with it - so it is rendered here, from the same store, with the
    // same three states and a Close button. `/export` keeps the feedback it always
    // had; what is gone is the dropdown.
    // ---------------------------------------------------------------------
    /**
     * The source the busy hook reads while the shipped controller is absent. A
     * constant observable with no snapshot: the renderer binds the Hook from the
     * inject face, so it must always be a source (never `undefined`) to keep the
     * component's Hook call order stable.
     */
    const ABSENT_SOURCE = {
      getSnapshot: () => undefined,
      subscribe: () => () => {},
    }

    /**
     * @param ctx - the owning client context.
     * @returns the shipped export controller, or `null` when it is not mounted.
     */
    function resolveDownloadController(ctx) {
      try {
        const service = typeof ctx.get === 'function' ? ctx.get(DOWNLOAD_SERVICE) : undefined
        return service !== undefined && service !== null && typeof service.download === 'function' ? service : null
      } catch (e) {
        return null
      }
    }

    /** The observable source the busy state is read from (never `undefined`). */
    function downloadSourceOf(controller) {
      const store = controller === null ? undefined : controller.store
      return store !== undefined && store !== null && typeof store.getSnapshot === 'function' ? store : ABSENT_SOURCE
    }

    /**
     * The dialog the seat owns: the shipped export's own feedback, drawn from the
     * same store the shipped seat read (`preparing` / `success` / `error`,
     * dismissed by the Close button and by the mask).
     * @param props - Session id, bound store hook, dismiss action, and copy.
     * @returns the modal contribution (nothing while the Session is idle).
     */
    function ExportDialog(props) {
      const { sessionId, t, dismiss, useSessionLogDownload } = props
      const entry = useSessionLogDownload((state) => (state === undefined || state === null ? undefined : state.bySession[String(sessionId)]))
      const open = entry !== undefined && entry !== null && entry.open === true
      const status = entry === undefined || entry === null ? undefined : entry.status
      const title =
        status === 'downloading'
          ? t('download.preparingTitle')
          : status === 'success'
            ? t('download.successTitle')
            : t('download.errorTitle')
      const description =
        status === 'downloading'
          ? t('download.preparingDescription')
          : status === 'success'
            ? t('download.successDescription')
            : (entry !== undefined && entry !== null && entry.error) || t('download.commandFailed')
      return h(Modal, {
        open: open,
        onClose: () => {
          dismiss(sessionId)
        },
        title: title,
        description: description,
        closeLabel: t('download.close'),
        footer: h(
          Button,
          {
            variant: 'primary',
            onClick: () => {
              dismiss(sessionId)
            },
          },
          t('download.close'),
        ),
      })
    }

    /**
     * The download icon button: one click exports, with no menu and no second
     * gesture. Its busy state is the shipped controller's own, so a second click
     * during an export cannot start another one.
     * @param props - Session id, bound store hook, request/dismiss, and copy.
     * @returns the header seat: the button plus the seat's own dialog.
     */
    function SessionLogDownloadAction(props) {
      const { sessionId, t, request, dismiss, available, useSessionLogDownload } = props
      const entry = useSessionLogDownload((state) => (state === undefined || state === null ? undefined : state.bySession[String(sessionId)]))
      const busy = entry !== undefined && entry !== null && entry.status === 'downloading'
      const ready = available === true
      const enabled = ready && !busy
      const label = ready === false ? t('download.unavailable') : busy ? t('download.busy') : t('download.title')
      return h(
        React.Fragment,
        null,
        h(
          Tooltip,
          { label: label, side: 'bottom', delayMs: 500 },
          h(
            'button',
            {
              type: 'button',
              className: 'dst-button',
              'data-dsh-session-log-download': '',
              'aria-label': t('download.title'),
              'aria-busy': busy ? 'true' : 'false',
              disabled: !enabled,
              // A disabled control fires no pointer events for the custom tooltip,
              // so the native one carries the reason.
              title: ready ? undefined : label,
              onClick: () => {
                if (!enabled) return
                request(sessionId)
              },
            },
            h(DownloadGlyph, { size: 15 }),
          ),
        ),
        h(ExportDialog, { sessionId: sessionId, t: t, dismiss: dismiss, useSessionLogDownload: useSessionLogDownload }),
      )
    }

    /**
     * The Copy-session-as-Markdown header icon. The shipped three-dot menu
     * entry was removed on request and this one-click control replaces it,
     * sitting beside the existing download seat. It reads the shipped
     * `/api/session.markdown` route and uses a deferred ClipboardItem write
     * while the preparation is in flight (the shipped controller's own trick),
     * with `writeClipboard` as the fallback.
     * @param props - Session id and localized copy.
     * @returns the icon button and its short clipboard toast.
     */
    function CopyMarkdownAction(props) {
      const { sessionId, t } = props
      const anchor = React.useRef(null)
      const sequence = React.useRef(0)
      const [busy, setBusy] = React.useState(false)
      const [toast, setToast] = React.useState(null)
      const run = async () => {
        if (busy) return
        setBusy(true)
        setToast(null)
        try {
          const route = 'api/session.markdown?sessionId=' + encodeURIComponent(String(sessionId))
          const preparation = fetch(route, { credentials: 'same-origin' })
          const textPromise = preparation.then(async (response) => {
            if (!response.ok) throw new Error('Session Markdown request failed: HTTP ' + response.status)
            return response.text()
          })
          const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined
          if (
            typeof ClipboardItem === 'function' &&
            clipboard !== undefined &&
            clipboard !== null &&
            typeof clipboard.write === 'function'
          ) {
            const data = textPromise.then((text) => new Blob([text], { type: 'text/plain' }))
            await clipboard.write([new ClipboardItem({ 'text/plain': data })])
          } else {
            const text = await textPromise
            if (typeof primitives.writeClipboard !== 'function') throw new Error('clipboard write is unavailable')
            const accepted = await primitives.writeClipboard(text)
            if (!accepted) throw new Error('clipboard write was refused')
          }
          sequence.current += 1
          setToast({ seq: sequence.current, ok: true, text: t('copyMarkdown.copied') })
        } catch (err) {
          sequence.current += 1
          setToast({ seq: sequence.current, ok: false, text: t('copyMarkdown.failed') })
          // eslint-disable-next-line no-console
          console.warn('[dsh-themes] copy session as Markdown failed', err && err.message ? err.message : err)
        } finally {
          setBusy(false)
        }
      }
      return h(
        React.Fragment,
        null,
        h(
          Tooltip,
          { label: busy ? t('copyMarkdown.busy') : t('copyMarkdown.title'), side: 'bottom', delayMs: 500 },
          h(
            'div',
            { className: 'dst-slot', ref: anchor },
            h(
              'button',
              {
                type: 'button',
                className: 'dst-button',
                'data-dsh-copy-session-markdown': '',
                'aria-label': t('copyMarkdown.title'),
                'aria-busy': busy ? 'true' : 'false',
                disabled: busy,
                onClick: () => {
                  run()
                },
              },
              h(CopyGlyph, { size: 15 }),
            ),
          ),
        ),
        toast !== null && anchor.current !== null
          ? h(Toast, {
              key: toast.seq,
              text: toast.text,
              icon: h(toast.ok ? CheckGlyph : WarningGlyph, {}),
              anchor: anchor.current,
              onDone: () => {
                setToast(null)
              },
            })
          : null,
      )
    }

    // ---------------------------------------------------------------------
    // The screenshot control (alpha.10).
    //
    // WHAT "THE WEBPAGE" IS HERE. The Web GUI is a fixed-viewport shell: the
    // document itself does not scroll - the columns do, each keeping its own
    // position. So 100% width and 100% height of the page is exactly the tab's
    // visible box, and one frame of the tab's own surface is the whole thing: no
    // stitching, no scrolled-out remainder to guess at.
    //
    // WHY THE BROWSER TAKES THE PICTURE. Only the page can photograph itself in
    // real pixels. A DOM-to-canvas render would have to stand in for the engine
    // (dialogs and menus are portalled, the app paints itself from layers of
    // hashed stylesheets), and a headless browser
    // pointed at the same URL would photograph a FRESH load - the open tab, the
    // editor buffer and the dock are THIS client's state, not the server's.
    // `getDisplayMedia` with `preferCurrentTab` is the one API that hands the page
    // its own pixels, so that is what the button asks for: the browser shows its
    // share prompt, the stream is stopped the instant the frame is grabbed.
    //
    // WHERE THE FILE GOES. Not the download folder. The PNG is POSTed to the
    // package's host route, which writes it to THIS machine's Desktop and answers
    // the path (see lib/index.js) - and if that row is not mounted, the browser's
    // own download is the fallback, so the control still produces a picture.
    // ---------------------------------------------------------------------
    /**
     * The screenshot glyph: a camera. The shipped primitive set has no capture
     * icon, so this draws its own 16px outline in the weight of the icons beside
     * it, stroked in `currentColor` so it follows the button (and the app theme).
     */
    function IconScreenshotOutline16(props) {
      const size = props && typeof props.size === 'number' ? props.size : 16
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 16 16',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.2,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
          focusable: 'false',
        },
        h('path', { d: 'M5.6 4.2 6.4 2.6h3.2l.8 1.6' }),
        h('rect', { x: '1.4', y: '4.2', width: '13.2', height: '9.4', rx: '2' }),
        h('circle', { cx: '8', cy: '9', r: '2.6' }),
      )
    }

    /** One animation frame, so a paint that was just requested has landed. */
    function nextFrame() {
      return new Promise((resolve) => {
        if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
          window.requestAnimationFrame(() => resolve())
        } else {
          setTimeout(resolve, 60)
        }
      })
    }

    /** Resolve once the capture surface has delivered its first frame. */
    function firstFrame(video) {
      if (typeof video.requestVideoFrameCallback === 'function') {
        return new Promise((resolve) => {
          video.requestVideoFrameCallback(() => resolve())
        })
      }
      return new Promise((resolve) => {
        setTimeout(resolve, 160)
      })
    }

    /**
     * Capture this tab at its own size, as a PNG.
     *
     * The picture is the interface as it stands, this package's own three header
     * controls included. The one thing taken out of the frame is the OPEN TOOLTIP
     * bubble (the `html[data-dsh-screenshot]` rule above), because a hover card is
     * not part of the interface and the pointer is usually still on the button
     * that started the capture. That button asks its own Tooltip to close while
     * the capture runs (`disabled`), so there is normally no bubble left to hide.
     *
     * @param t - the locale lookup, for the failure copy the caller shows.
     * @returns {Promise<{blob: Blob, width: number, height: number}>} the picture.
     */
    async function captureTab(t) {
      const media = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined
      if (!media || typeof media.getDisplayMedia !== 'function') {
        throw new Error(t('screenshot.unsupported'))
      }
      let stream
      try {
        stream = await media.getDisplayMedia({
          video: { displaySurface: 'browser' },
          audio: false,
          // Chrome / Edge hints: offer THIS tab, allow it to be picked, and do not
          // offer to switch the shared surface mid-capture.
          preferCurrentTab: true,
          selfBrowserSurface: 'include',
          surfaceSwitching: 'exclude',
        })
      } catch (err) {
        // The user dismissed the picker, or the browser refused the surface.
        throw new Error(t('screenshot.cancelled'))
      }
      const root = typeof document !== 'undefined' ? document.documentElement : null
      try {
        const video = document.createElement('video')
        video.muted = true
        video.playsInline = true
        video.srcObject = stream
        await video.play()
        if (root !== null) root.setAttribute('data-dsh-screenshot', '')
        if (document.activeElement && typeof document.activeElement.blur === 'function') {
          document.activeElement.blur()
        }
        await firstFrame(video)
        // Two frames, not one: the first rAF callback can still run before the
        // repaint that the hidden-controls attribute just caused, and the capture
        // surface delivers whole composited frames.
        await nextFrame()
        await nextFrame()
        const track = typeof stream.getVideoTracks === 'function' ? stream.getVideoTracks()[0] : undefined
        const settings = track && typeof track.getSettings === 'function' ? track.getSettings() : {}
        const width = video.videoWidth || settings.width || 0
        const height = video.videoHeight || settings.height || 0
        if (!width || !height) throw new Error(t('screenshot.failed'))
        const canvas = document.createElement('canvas')
        canvas.width = width
        canvas.height = height
        const painter = canvas.getContext('2d')
        if (!painter) throw new Error(t('screenshot.failed'))
        painter.drawImage(video, 0, 0, width, height)
        const blob = await new Promise((resolve, reject) => {
          canvas.toBlob((value) => (value ? resolve(value) : reject(new Error(t('screenshot.failed')))), 'image/png')
        })
        return { blob: blob, width: width, height: height }
      } finally {
        if (root !== null) root.removeAttribute('data-dsh-screenshot')
        const tracks = typeof stream.getTracks === 'function' ? stream.getTracks() : []
        for (const track of tracks) {
          try {
            track.stop()
          } catch (err) {}
        }
      }
    }

    /** The PNG's name: the pack's name plus a local timestamp, `-2` on collision. */
    function screenshotName(date) {
      const pad = (value) => String(value).padStart(2, '0')
      return (
        SCREENSHOT_PREFIX +
        String(date.getFullYear()) +
        pad(date.getMonth() + 1) +
        pad(date.getDate()) +
        '-' +
        pad(date.getHours()) +
        pad(date.getMinutes()) +
        pad(date.getSeconds()) +
        '.png'
      )
    }

    /** Hand the PNG to the browser's own download (the fallback path). */
    function downloadPng(blob, name) {
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = name
      anchor.rel = 'noopener'
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      setTimeout(() => URL.revokeObjectURL(url), 10000)
    }

    /**
     * Save the PNG: the host route first (the file lands on this machine's
     * Desktop), the browser's download as the fallback.
     * @returns {Promise<{path: string|null}>} the saved path, or `null` when the
     *   browser took the file instead.
     */
    async function deliverPng(blob, name) {
      try {
        const response = await fetch(SCREENSHOT_ROUTE, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'image/png' },
          body: blob,
        })
        const payload = await response.json().catch(() => null)
        if (response.ok && payload && payload.ok === true && typeof payload.path === 'string') {
          return { path: payload.path }
        }
      } catch (err) {
        /* no route (or no host half): the browser download below still saves it */
      }
      downloadPng(blob, name)
      return { path: null }
    }

    /**
     * The screenshot button and its toast. One click captures the window; the
     * toast reports where the file went - the host path the route answered, or
     * that the browser took the download - and a failure is reported in the same
     * place instead of being swallowed.
     */
    function ScreenshotAction(props) {
      const t = props.t
      const anchor = React.useRef(null)
      const sequence = React.useRef(0)
      const [busy, setBusy] = React.useState(false)
      const [toast, setToast] = React.useState(null)
      const label = busy ? t('screenshot.busy') : t('screenshot.title')
      const run = async () => {
        if (busy) return
        setBusy(true)
        setToast(null)
        try {
          const shot = await captureTab(t)
          const saved = await deliverPng(shot.blob, screenshotName(new Date()))
          sequence.current += 1
          setToast({
            seq: sequence.current,
            ok: true,
            text: saved.path === null ? t('screenshot.downloaded') : t('screenshot.saved', { path: saved.path }),
          })
        } catch (err) {
          sequence.current += 1
          setToast({
            seq: sequence.current,
            ok: false,
            text: err && err.message ? err.message : t('screenshot.failed'),
          })
          // eslint-disable-next-line no-console
          console.warn('[dsh-themes] screenshot failed', err && err.message ? err.message : err)
        } finally {
          setBusy(false)
        }
      }
      return h(
        React.Fragment,
        null,
        h(
          Tooltip,
          // `disabled` while the capture runs: the shipped Tooltip closes its
          // bubble and refuses to reopen (its own effect, keyed on this prop), so
          // this button's hover card cannot end up in the frame even though the
          // pointer is still on it when the captured surface arrives.
          { label: label, side: 'bottom', delayMs: 500, disabled: busy },
          h(
            'div',
            { className: 'dst-slot', ref: anchor },
            h(
              'button',
              {
                type: 'button',
                className: 'dst-button',
                'data-dsh-screenshot': '',
                'aria-label': t('screenshot.title'),
                'aria-busy': busy ? 'true' : 'false',
                disabled: busy,
                onClick: () => {
                  run()
                },
              },
              h(IconScreenshotOutline16, { size: 15 }),
            ),
          ),
        ),
        // The shipped Toast portals a one-line message anchored to the control.
        // It is only reachable after an attempt, so the anchor element exists by
        // the time it renders.
        toast !== null && anchor.current !== null
          ? h(Toast, {
              key: toast.seq,
              text: toast.text,
              icon: h(toast.ok ? CheckGlyph : WarningGlyph, {}),
              anchor: anchor.current,
              onDone: () => {
                setToast(null)
              },
            })
          : null,
      )
    }

    // ---------------------------------------------------------------------
    // The page-zoom control (alpha.15).
    //
    // WHAT IT IS FOR. A Chrome tab zooms the page itself with Ctrl+ / Ctrl- and
    // Ctrl+wheel - the BROWSER's own page zoom, which no page can invoke - and
    // the keyboard gesture leaves no readout on the page. So the pack draws one:
    // a magnifier button in the header that drops the level in force and the two
    // steps, `+` and `-`.
    //
    // HOW A PAGE CAN ZOOM ITSELF. `zoom` on the document element. It is
    // engine-neutral CSS - Chromium and WebKit have carried it for years,
    // Firefox since 126 - so ONE code path zooms a Chrome tab and the shell's
    // WebView, with no host half, no Tauri API, no permission and no
    // dependency: the bundle stays browser-only. Chromium divides the initial
    // containing block by the root's zoom, so the shell's own dress
    // (`html,body,#root{height:100%}`) still fills the window exactly, and the
    // layout viewport it sees really is the narrower one - a page zoom, not a
    // transform of a picture.
    //
    // WHAT IT IS NOT. Not the keyboard: the control never listens for a key.
    // Swallowing Ctrl+ and Ctrl- in the page would DOUBLE the zoom in a browser,
    // where the gesture already works, and the shell is the only place the
    // button is needed. Not a guess either: the ladder is Chrome's own rungs,
    // cut at 50% and 200% for the reason recorded with it (a browser zoom
    // reflows the shell, so a high enough rung pushes this very button out of
    // the window - measured, not assumed), and 100% REMOVES the declaration
    // instead of writing `zoom:1`, so a page nobody has zoomed keeps exactly the
    // style attribute the harness shipped.
    //
    // ONE HONEST LIMIT, stated rather than hidden: `vh` is resolved against the
    // real viewport and CSS `zoom` does not change it, while `window.innerWidth`
    // keeps reporting unscaled pixels. The shell is laid out in percentages, so
    // nothing in the frame is affected, but the few `max-height:calc(100vh - X)`
    // rules on portalled menus and dialogs (shipped CSS, not this package's) are
    // a little more generous than a browser zoom at the same level. Nothing
    // overflows the window: `position:fixed;inset:0` surfaces still span it.
    //
    // AND THE ONE PIECE OF FRAME GEOMETRY THAT IS NOT A PERCENTAGE (alpha.16).
    // The frame solves its columns from `getBoundingClientRect().width`, which a
    // root `zoom` SCALES, while it places the right bar's outer seam with
    // `left: viewport - rightbar`, which is layout pixels - so a level slid that
    // seam off the edge it belongs on and the bar became undraggable. That one
    // is FIXED rather than documented: `installZoomSeam` names the OPEN PANEL as
    // a CSS anchor while a zoom is in force and sets the seam to the anchor's
    // left edge. The panel, not the column: at a zoom the solve reads the scaled
    // rect and returns a width the grid track does not match (measured at 90% on
    // a 1440px frame: a 616px panel in a 648px track), so the column's edge is not
    // the seam. Measured against a replica of the frame at 90% and 125%: the
    // handle sits on the panel to 0.00px and a drag still resizes it. The
    // frame's other visual-pixel numbers under a zoom - the 45% first-open width
    // and the 70% drag ceiling - stay as they are: they are proportions of the
    // window that a zoom is expected to shrink, not a control that stops working.
    // ---------------------------------------------------------------------
    /**
     * The zoom glyphs: one magnifier for the button, the same lens carrying the
     * sign for each menu entry. Drawn here - a 16px box and a 1.2px
     * `currentColor` outline, the weight of the icons beside them - because the
     * shipped primitive set has no zoom glyph, the same reason the screenshot
     * camera and the appearance mark are drawn here.
     */
    function magnifier(size, mark) {
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 16 16',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.2,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
          focusable: 'false',
        },
        h('circle', { cx: '6.9', cy: '6.9', r: '4.3' }),
        h('path', { d: 'M10.1 10.1 14.3 14.3' }),
        mark,
      )
    }

    function IconZoomOutline16(props) {
      return magnifier(props && typeof props.size === 'number' ? props.size : 16, null)
    }

    function IconZoomInOutline16(props) {
      return magnifier(
        props && typeof props.size === 'number' ? props.size : 16,
        h('path', { d: 'M6.9 4.9v4M4.9 6.9h4' }),
      )
    }

    function IconZoomOutOutline16(props) {
      return magnifier(props && typeof props.size === 'number' ? props.size : 16, h('path', { d: 'M4.9 6.9h4' }))
    }

    // ---------------------------------------------------------------------
    // The pack's own durable state (alpha.17)
    //
    // Two things on this package used to be remembered per BROWSER: the page
    // zoom in localStorage, and the extension theme not at all. localStorage is
    // per ORIGIN and per browser PROFILE, so a Chrome tab and the desktop
    // window's WebView never shared it - and the desktop shell prefers port 3080
    // and falls back to a free one, so even one host lost it by moving a port.
    // The extension theme was worse: ui-theme's durable preference schema
    // accepts `light` / `dark` / `system` only, so Nord and Monokai were an
    // in-process choice a reload threw away.
    //
    // Both now go through the pack's `uiState` service (dsh-ui-state), which is
    // the `ui-state` entry's own volatile config in the profile's Cordis patch
    // document - one document BOTH hosts read. localStorage
    // stays as the fallback, so this control still remembers its level in a
    // profile that installed this bundle without that one, and the service is
    // resolved lazily and never declared in `inject` for exactly that reason.
    // ---------------------------------------------------------------------
    /** The `uiState` service once `apply` has found it, or `null`. */
    let sharedState = null
    /** Whether the remembered extension theme has been put back this load. */
    let themeRestored = false
    /**
     * The extension theme this control WANTS in force, or `''` for none.
     *
     * This is the fix for the bug that made Nord and Monokai look broken
     * (alpha.18), and it is worth stating plainly, because the mechanism is not
     * obvious and it was NOT caused by the persistence: ui-theme's
     * `ThemeRuntime.adopt()` assigns its `preference` from its DURABLE section
     * every time its durable form notifies, and that form notifies whenever
     * the settings DOCUMENT changes - which any write to any entry's config causes,
     * including this pack's own zoom and dock writes. An extension theme is
     * never written to that durable section (the schema does not accept it), so
     * choosing Nord applied it and the very next settings write snapped the app
     * back to the durable built-in. Measured against the real ui-theme runtime:
     * `setTheme('nord')` takes effect, one scope notification later the
     * preference is `light` again.
     *
     * So an extension theme is not a one-shot choice here, it is a DESIRED STATE
     * this control keeps applied, and `reconcileTheme` below is what keeps it.
     */
    let desiredTheme = ''
    /** ui-theme's durable revision when {@link desiredTheme} was last applied. */
    let durableRevisionSeen = undefined
    /** Re-entrancy guard: applying a theme publishes, which re-enters the listener. */
    let reconciling = false

    /**
     * Resolve the pack's shared-state service.
     * @param ctx - the owning client context.
     * @returns the service, or `null` when this profile does not install it.
     */
    function uiStateService(ctx) {
      try {
        const service = ctx && typeof ctx.get === 'function' ? ctx.get('uiState') : undefined
        const usable = service && typeof service.get === 'function' && typeof service.set === 'function'
        return usable ? service : null
      } catch (err) {
        return null
      }
    }

    /**
     * Whether the shared state has accepted a section yet. Until it has, every
     * field reads as its schema default - which is why nothing may be persisted
     * or restored from it before this answers true.
     * @returns {boolean} readiness.
     */
    function sharedReady() {
      if (sharedState === null || typeof sharedState.status !== 'function') return false
      try {
        return sharedState.status() === 'ready'
      } catch (err) {
        return false
      }
    }

    /**
     * A READ-ONLY binding to ui-theme's own durable form, used for ONE thing:
     * telling a deliberate built-in choice apart from ui-theme re-adopting its
     * durable value. Resolved lazily and never declared in `inject`; a profile
     * without the settings transport simply gets no tie-break.
     *
     * The medium is the row's own ENTRY FORM (`ctx.configForms.get('ui-theme')`),
     * which is what `@deepseek-ai/dsh` 0.2.0 replaced the `settingsScope`
     * namespace binder with: a plugin's durable preference now lives in the form
     * the Host projects from its `.volatile()` Config, and the snapshot carries
     * the same `revision` this tie-break reads.
     * @param ctx - the owning client context.
     * @returns the bound form scope, or `null`.
     */
    function bindDurableThemeScope(ctx) {
      try {
        const forms = ctx && typeof ctx.get === 'function' ? ctx.get('configForms') : undefined
        if (!forms || typeof forms.get !== 'function') return null
        return forms.get(THEME_SERVICE_NAMESPACE)
      } catch (err) {
        return null
      }
    }

    /** @returns {number|undefined} ui-theme's durable form revision. */
    function durableRevision() {
      if (durableScope === null) return undefined
      try {
        const snapshot = durableScope.getSnapshot()
        return snapshot && typeof snapshot.revision === 'number' ? snapshot.revision : undefined
      } catch (err) {
        return undefined
      }
    }

    /** Clear the remembered extension theme so the namespace reads as inherited. */
    function forgetRememberedTheme() {
      if (sharedState === null || typeof sharedState.unset !== 'function' || !sharedReady()) return
      const remembered = sharedState.get('theme')
      if (typeof remembered !== 'string' || remembered.length === 0) return
      try {
        sharedState.unset('theme')
      } catch (err) {
        console.warn('[dsh-themes] could not clear the theme', err && err.message ? err.message : err)
      }
    }

    /**
     * Apply an extension theme without re-entering the reconciler.
     * @param state - the theme state.
     * @param id - a registered extension theme id.
     * @returns {boolean} whether the service accepted it.
     */
    function applyDesiredTheme(state, id) {
      reconciling = true
      try {
        state.setTheme(id)
        durableRevisionSeen = durableRevision()
        return true
      } catch (err) {
        console.warn('[dsh-themes] could not apply the theme', err && err.message ? err.message : err)
        return false
      } finally {
        reconciling = false
      }
    }

    /**
     * The user chose an extension theme in this control's menu.
     * @param state - the theme state.
     * @param id - the theme id.
     */
    function chooseExtensionTheme(state, id) {
      desiredTheme = id
      durableRevisionSeen = durableRevision()
      if (sharedState !== null && sharedReady()) {
        try {
          sharedState.set('theme', id)
        } catch (err) {
          console.warn('[dsh-themes] could not remember the theme', err && err.message ? err.message : err)
        }
      }
      applyDesiredTheme(state, id)
    }

    /**
     * The user chose a built-in (light / dark / system) in this control's menu.
     * ui-theme persists that itself, so this only has to stop wanting an
     * extension and clear the field: the namespace then reads as inherited.
     * @param state - the theme state.
     * @param id - the built-in preference.
     */
    function chooseBuiltInTheme(state, id) {
      desiredTheme = ''
      forgetRememberedTheme()
      state.setTheme(id)
    }

    /**
     * Keep the desired extension theme applied.
     *
     * Called on every `theme/change`. When the preference is not the theme this
     * control wants, one of two things happened, and they must not be confused:
     *
     *   - **ui-theme re-adopted its durable value** (the consequence of any
     *     settings write, this pack's included). The extension theme must go
     *     straight back on - this is the whole point of the function.
     *   - **a surface that writes durably chose a built-in** - the shipped
     *     Settings > Appearance row. That was a person's decision made through
     *     ui-theme's own interface, and it wins.
     *
     * The tie-break is ui-theme's namespace REVISION, which moves only when
     * somebody writes that namespace: unchanged means nobody chose anything, so
     * it was a re-adopt; moved means a deliberate built-in choice. It is read
     * rather than inferred, and when it cannot be read (no settings transport)
     * the re-adopt reading is used, because losing the theme is the worse
     * failure of the two.
     *
     * Re-picking the built-in that was ALREADY durable is the one case this
     * cannot see - the revision does not move - so the extension theme is
     * re-applied. Picking a DIFFERENT built-in, which is what a person does when
     * leaving an extension theme, is always honoured. Setting the durable
     * built-in to that extension's own base scheme (`dark` for Nord) is
     * therefore the one shape of "leave Nord" that has to be done from this
     * control's menu instead.
     *
     * @param state - the theme state.
     */
    function reconcileTheme(state) {
      if (reconciling || desiredTheme === '') return
      if (!THEME_EXTENSIONS.some((item) => item.id === desiredTheme)) return
      const current = state.getSnapshot()
      const preference = current && typeof current.preference === 'string' ? current.preference : null
      if (preference === null || preference === desiredTheme) return
      const revision = durableRevision()
      if (revision !== undefined && durableRevisionSeen !== undefined && revision !== durableRevisionSeen) {
        desiredTheme = ''
        forgetRememberedTheme()
        return
      }
      applyDesiredTheme(state, desiredTheme)
    }

    /**
     * Put a remembered EXTENSION theme back, once per load.
     *
     * Only an id this package actually registered is honoured: `setTheme` throws
     * for an unknown id, and a registry entry another plugin owns may not be
     * mounted yet, so a stale id is left alone rather than raced at. The
     * light/dark/system pair needs nothing here at all - ui-theme restores those
     * itself from its own durable preference.
     * @param state - the theme state (its `setTheme` is the only write entry).
     */
    function restoreSharedTheme(state) {
      if (themeRestored || !sharedReady()) return
      const saved = sharedState.get('theme')
      if (typeof saved !== 'string' || saved.length === 0) {
        themeRestored = true
        return
      }
      // An id this package did not register is left alone (setTheme throws for an
      // unknown id) and not retried: it is not ours to apply.
      if (!THEME_EXTENSIONS.some((item) => item.id === saved)) {
        themeRestored = true
        return
      }
      desiredTheme = saved
      const current = state.getSnapshot()
      if (current && current.preference === saved) {
        themeRestored = true
        durableRevisionSeen = durableRevision()
        return
      }
      // Marked done only once the service ACCEPTED it: ui-theme provides its
      // service a tick after this row in some orders, and a `setTheme` that threw
      // must be retried by the next notification rather than lost.
      if (applyDesiredTheme(state, saved)) themeRestored = true
    }

    /** The document element, or `null` where there is no document (the checks). */
    function zoomRoot() {
      return typeof document !== 'undefined' && document.documentElement ? document.documentElement : null
    }

    /**
     * The remembered level, or 100. The pack's shared state answers first - it
     * is the one store both hosts read - and localStorage is the fallback for a
     * profile without dsh-ui-state. A value that is not on the ladder is ignored
     * either way: the ladder is the only thing this control ever writes, so
     * anything else was put there by hand and is not a level to honour.
     */
    function readZoom() {
      if (sharedReady()) {
        const shared = Number(sharedState.get('pageZoom'))
        if (ZOOM_STEPS.indexOf(shared) !== -1) return shared
      }
      try {
        const store = typeof window !== 'undefined' ? window.localStorage : undefined
        if (!store || typeof store.getItem !== 'function') return ZOOM_DEFAULT
        const saved = Number(store.getItem(ZOOM_KEY))
        return ZOOM_STEPS.indexOf(saved) === -1 ? ZOOM_DEFAULT : saved
      } catch (err) {
        // A browser that refuses storage (private mode, a locked-down WebView)
        // still zooms - the level is simply not remembered.
        return ZOOM_DEFAULT
      }
    }

    /**
     * Remember a level, for the next load AND for the other host. Both places
     * are written on purpose: the shared section is what the two hosts agree on,
     * and the localStorage copy is what keeps this working if dsh-ui-state is
     * uninstalled while this bundle stays - dropping it would silently lose the
     * level on the way back. Failure to store is never a failure to zoom.
     */
    function rememberZoom(percent) {
      if (sharedState !== null) {
        try {
          sharedState.set('pageZoom', percent)
        } catch (err) {}
      }
      try {
        const store = typeof window !== 'undefined' ? window.localStorage : undefined
        if (store && typeof store.setItem === 'function') store.setItem(ZOOM_KEY, String(percent))
      } catch (err) {}
    }

    /**
     * Put a level on the document. This is the whole zoom: one inline
     * declaration on <html>, removed again at the resting level.
     *
     * The marker rides with it (alpha.16), because the seam override must be
     * inert at 100%: one attribute write here is what tells that rule a zoom is
     * in force, and the clean removal beside the declaration is what tells it
     * the page is back to the one the harness shipped.
     */
    function applyZoom(percent) {
      const root = zoomRoot()
      if (root === null || !root.style) return
      if (percent === ZOOM_DEFAULT) {
        root.style.removeProperty('zoom')
        if (typeof root.removeAttribute === 'function') root.removeAttribute(ZOOM_MARKER)
      } else {
        root.style.setProperty('zoom', String(percent / 100))
        if (typeof root.setAttribute === 'function') root.setAttribute(ZOOM_MARKER, '')
      }
    }

    /**
     * One step along the ladder. An unknown level steps from the resting one,
     * and either end of the ladder is the clamp (the button stays available; the
     * level simply does not move).
     */
    function stepZoom(percent, direction) {
      const found = ZOOM_STEPS.indexOf(percent)
      const index = found === -1 ? ZOOM_STEPS.indexOf(ZOOM_DEFAULT) : found
      const next = index + (direction > 0 ? 1 : -1)
      return next < 0 || next >= ZOOM_STEPS.length ? percent : ZOOM_STEPS[next]
    }

    /**
     * The zoom button and its dropdown.
     *
     * THE MENU STAYS OPEN over a step, which is the browser's own zoom submenu
     * (three-dot > Zoom): a level is usually walked to, and closing after every
     * click would make four steps four open-menu gestures. The shipped Menu
     * closes itself on a pointer press outside the anchor and its list and on
     * Escape, so leaving it open costs the reader nothing - both of those call
     * the `onClose` this control renders.
     */
    function ZoomAction(props) {
      const t = props.t
      const [percent, setPercent] = React.useState(readZoom)
      const [open, setOpen] = React.useState(false)
      // The shared level arrives from the HOST a tick after the first render -
      // the settings mirror is a wire read - so the control adopts it when it
      // lands: a menu reading "100%" over a page drawn at 125% is a bug, not a
      // cosmetic delay. `adopt` also runs on subscription, which covers the
      // other order (a warm mirror that was already ready before this mounted).
      React.useEffect(() => {
        if (sharedState === null || typeof sharedState.subscribe !== 'function') return undefined
        const adopt = () => {
          if (!sharedReady()) return
          const saved = Number(sharedState.get('pageZoom'))
          if (ZOOM_STEPS.indexOf(saved) === -1) return
          setPercent(saved)
          applyZoom(saved)
        }
        adopt()
        return sharedState.subscribe(adopt)
      }, [])
      const label = t('zoom.current', { percent: percent })
      const step = (direction) => {
        const next = stepZoom(percent, direction)
        if (next === percent) return
        setPercent(next)
        applyZoom(next)
        rememberZoom(next)
      }
      return h(Menu, {
        open: open,
        align: 'end',
        dense: true,
        onClose: () => setOpen(false),
        items: [
          { type: 'label', id: 'zoom-level', text: t('zoom.level', { percent: percent }) },
          // The ends of the ladder are DISABLED rather than silently inert, the
          // way a browser greys out its own Zoom in / Zoom out at 25% and 500%.
          {
            id: 'zoom-in',
            label: t('zoom.in'),
            icon: h(IconZoomInOutline16, { size: 16 }),
            disabled: percent === ZOOM_STEPS[ZOOM_STEPS.length - 1],
          },
          {
            id: 'zoom-out',
            label: t('zoom.out'),
            icon: h(IconZoomOutOutline16, { size: 16 }),
            disabled: percent === ZOOM_STEPS[0],
          },
        ],
        onSelect: (id) => {
          if (id === 'zoom-in') step(1)
          else if (id === 'zoom-out') step(-1)
        },
        anchor: h(
          'div',
          { className: 'dst-slot' },
          h(
            Tooltip,
            { label: label, side: 'bottom', delayMs: 500 },
            h(
              'button',
              {
                type: 'button',
                className: 'dst-button',
                // The level the button is showing, the way the Themes button
                // carries the active preference: readable from the DOM.
                'data-dsh-page-zoom': String(percent),
                'aria-label': label,
                'aria-haspopup': 'menu',
                'aria-expanded': open,
                onClick: () => setOpen((value) => !value),
              },
              h(IconZoomOutline16, { size: 15 }),
            ),
          ),
        ),
      })
    }

    // ---------------------------------------------------------------------
    // Plugin entry
    // ---------------------------------------------------------------------
    /** Services required to register copy and take a seat in the header. */
    const inject = ['slots', 'locale']

    function apply(ctx) {
      // alpha.17: the pack's durable section, when this profile installs it.
      // Resolved BEFORE the first zoom read so `readZoom` can prefer it, and
      // never declared in `inject` - this row must keep working in a profile
      // that has this bundle without dsh-ui-state, where localStorage is the
      // only memory there has ever been.
      sharedState = uiStateService(ctx)
      // The tie-break for `reconcileTheme`: ui-theme's own durable revision.
      durableScope = bindDurableThemeScope(ctx)
      // alpha.15: the remembered PAGE ZOOM goes on before this row's first
      // render, so the app mounts at the level the reader left it at - in a
      // browser tab the browser remembers its own zoom, but the shell the
      // control was built for has none of its own, so this is the only memory
      // there is. Nothing is written back here: a fresh profile stays untouched.
      // (The host ALSO inlines the shared level into the page before the shell
      // mounts, so in the common case this call is re-applying the same value
      // rather than causing the reflow the injection exists to avoid.)
      applyZoom(readZoom())
      const state = createThemeState(ctx)
      ctx.effect(
        () =>
          ctx.locale.register(LOCALE_NS, {
            zh,
            en,
          }),
        'dsh-themes: dictionaries',
      )
      // alpha.12: this pack's own palettes go into the shipped registry. The
      // control's menu lists what the REGISTRY holds, so registering is the whole
      // of "adding a theme" - there is no second list to keep in step. ui-theme
      // can provide its service a tick after this row, hence the second call on
      // the post-boot microtask and the one on every later change below.
      const ensureThemes = () => registerThemeExtensions(ctx)
      ensureThemes()
      // Every accepted preference change (from this control, from Settings, or
      // from the OS while the preference is `system`) arrives here. It is also
      // where an EXTENSION theme is KEPT in force (alpha.17/18): ui-theme stores
      // the built-in three only, and it re-adopts that durable value on every
      // settings-document change, so a remembered Nord would otherwise be
      // discarded the moment anything - including this pack's own zoom or dock
      // write - touched the document.
      if (typeof ctx.on === 'function') {
        ctx.on('theme/change', (snapshot) => {
          ensureThemes()
          state.adopt(snapshot)
          reconcileTheme(state)
        })
      }
      // ui-theme may provide the service a tick after this row activates; the
      // microtask picks up the snapshot once every plugin has applied. A change
      // made later always arrives as a `theme/change` event (including the
      // namespace refetch after a reconnect), so no DOM observation is needed
      // here - the palette itself is not this control's business.
      Promise.resolve().then(() => {
        ensureThemes()
        state.refresh()
      })

      // The shared section is a wire read, so it lands after this row activates:
      // adopt it once it does - the remembered extension theme, and the zoom's
      // own document write (the control's own label is adopted by ZoomAction,
      // which is the only place that holds it).
      if (sharedState !== null && typeof sharedState.subscribe === 'function') {
        const adoptShared = () => {
          if (sharedReady()) {
            const saved = Number(sharedState.get('pageZoom'))
            if (ZOOM_STEPS.indexOf(saved) !== -1) applyZoom(saved)
          }
          restoreSharedTheme(state)
        }
        adoptShared()
        sharedState.subscribe(adoptShared)
      }

      // The Markdown paper copies ui-theme's own light declarations, and those
      // stylesheets may land a tick after this row (both are boot plugins): try
      // at once, again on the next tick, and once more whenever the theme
      // changes (a palette swap re-registers the sheets, so the copy is rebuilt
      // from whatever the theme declares then).
      installMarkdownPaper()
      Promise.resolve().then(() => {
        installMarkdownPaper()
      })
      if (typeof ctx.on === 'function') {
        ctx.on('theme/change', () => {
          installMarkdownPaper()
        })
      }

      // One-shot: the viewer-menu override is static CSS.
      installMarkdownChrome()

      // One-shot: the left column's top bar is static CSS too, and belongs to
      // the frame rather than to any one appearance.
      installLeftTopBar()

      // The band's SECOND ROW (alpha.29): Settings, Plugins, Media, mounted into
      // the 36px strip the top bar above leaves empty. The one override here
      // that mounts DOM instead of CSS, because the sidebar declares no slot for
      // that row - see the band section for why nothing else can fill it.
      ctx.effect(
        () => {
          const dispose = installBandActions(ctx)
          return typeof dispose === 'function' ? dispose : () => {}
        },
        'dsh-themes: band actions',
      )

      // One-shot (alpha.25, and alpha.27 for the top rows): the band's second
      // hairline - the mid-band line the
      // middle column draws at y=40 (its left-column half is the branding row's
      // pseudo-element, written above with the top bar), the centring of all
      // three columns' top-row content on the y=20 above it, and the 38px bar
      // the right bar's Start tab was missing.
      installBandLines()

      // One-shot (alpha.22): the global panel rows move to the column's foot -
      // the workspaces region takes their seat under "New Session" and Plugins
      // comes to rest immediately above Settings. Static CSS again, and part of
      // the frame's own arrangement rather than of any one appearance.
      installSidebarOrder()

      // One-shot (alpha.9): the header's shipped corner toggle joins the round
      // outline the pack's own header icon buttons draw.
      installHeaderRing()

      // One-shot (alpha.16): the right bar's outer seam keeps sitting on the
      // right column's edge while a page zoom is in force - inert at 100%.
      installZoomSeam()

      // One-shot (alpha.21): the account menu's shipped **Feedback** row is
      // hidden, so nothing here opens the external feedback form.
      installAccountMenu()

      // Hide the Session menu's two export rows: Download already has its own
      // header icon, and Copy now has the new one-click header icon below.
      ctx.effect(
        () => {
          const dispose = installSessionMenu()
          return typeof dispose === 'function' ? dispose : () => {}
        },
        'dsh-themes: hide the Session-menu export rows',
      )

      try {
        ctx.effect(
          () =>
            ctx.slots.inject(HEADER_SLOT, () =>
              ctx.slots.register(
                {
                  name: HEADER_SLOT,
                  id: THEMES_ID,
                  order: HEADER_ORDER,
                  locale: LOCALE_NS,
                  inject: () => ({ themeState: state }),
                },
                ThemesAction,
              ),
            ),
          'dsh-themes: header control',
        )
        // The screenshot control (alpha.10): one more occupant of the same list,
        // one order step LEFT of the Themes control (lower renders first), so the
        // three controls read capture | themes | download next to Open In.
        ctx.effect(
          () =>
            ctx.slots.inject(HEADER_SLOT, () =>
              ctx.slots.register(
                {
                  name: HEADER_SLOT,
                  id: SCREENSHOT_ID,
                  order: SCREENSHOT_ORDER,
                  locale: LOCALE_NS,
                  inject: () => ({}),
                },
                ScreenshotAction,
              ),
            ),
          'dsh-themes: screenshot control',
        )
        // The page-zoom control (alpha.15): the fourth occupant of the same
        // list, one more order step LEFT (lower renders first), so the row reads
        // zoom | capture | themes | download next to Open In. It is the one
        // control here that replaces a browser GESTURE rather than a shipped
        // control, which is why it exists at all: a browser zoom reflows the shell, and
        // the frame's layout is exactly what this control leaves alone.
        ctx.effect(
          () =>
            ctx.slots.inject(HEADER_SLOT, () =>
              ctx.slots.register(
                {
                  name: HEADER_SLOT,
                  id: ZOOM_ID,
                  order: ZOOM_ORDER,
                  locale: LOCALE_NS,
                  inject: () => ({}),
                },
                ZoomAction,
              ),
            ),
          'dsh-themes: page-zoom control',
        )
        // The Session-log download seat (alpha.9): the SHIPPED occupant's id one
        // priority lower, which in a list slot is what makes this registration the
        // rendered one - the three-dot button with its one-item menu stops
        // rendering and this package's download button takes the seat.
        ctx.effect(
          () =>
            ctx.slots.inject(HEADER_SLOT, () =>
              ctx.slots.register(
                {
                  name: HEADER_SLOT,
                  id: DOWNLOAD_SEAT_ID,
                  order: DOWNLOAD_SEAT_ORDER,
                  priority: DOWNLOAD_SEAT_PRIORITY,
                  locale: LOCALE_NS,
                  inject: () => {
                    const controller = resolveDownloadController(ctx)
                    return {
                      hooks: { sessionLogDownload: downloadSourceOf(controller) },
                      request: (sessionId) => {
                        const live = resolveDownloadController(ctx)
                        if (live !== null) live.download(sessionId)
                      },
                      dismiss: (sessionId) => {
                        const live = resolveDownloadController(ctx)
                        if (live !== null) live.dismiss(sessionId)
                      },
                      available: controller !== null,
                    }
                  },
                },
                SessionLogDownloadAction,
              ),
            ),
          'dsh-themes: session-log download seat',
        )
        // The Copy-session-as-Markdown header icon: the replacement for the
        // removed Session-menu row. It sits just right of the download seat.
        ctx.effect(
          () =>
            ctx.slots.inject(HEADER_SLOT, () =>
              ctx.slots.register(
                {
                  name: HEADER_SLOT,
                  id: COPY_SESSION_ID,
                  order: COPY_SESSION_ORDER,
                  locale: LOCALE_NS,
                  inject: () => ({}),
                },
                CopyMarkdownAction,
              ),
            ),
          'dsh-themes: copy-session-as-Markdown header control',
        )
        ctx.logger?.debug?.(
          '[dsh-themes] header controls registered (' +
            PLUGIN_VERSION +
            '): zoom at order ' +
            ZOOM_ORDER +
            ', screenshot at order ' +
            SCREENSHOT_ORDER +
            ', themes at order ' +
            HEADER_ORDER +
            ' left of Open In at ' +
            OPEN_IN_APP_ORDER +
            ', download seat ' +
            DOWNLOAD_SEAT_ID +
            ' at priority ' +
            DOWNLOAD_SEAT_PRIORITY,
        )
      } catch (err) {
        // eslint-disable-next-line no-console
        console.error('[dsh-themes] activation failed', err)
        ctx.logger?.warn?.('[dsh-themes] activation failed', err && err.message ? err.message : err)
      }
    }

    exports.name = 'dsh-themes'
    exports.inject = inject
    exports.apply = apply
    return module.exports
  },
})

// # sourceMappingURL=client.js.map
