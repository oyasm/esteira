"""Builds the Esteira type family from one stroke skeleton.
Run: uv run --no-project --with fonttools --with skia-pathops python design/font/build.py
Each glyph is described once as centre-line strokes (lines and elliptical arcs); the
script thickens them per style and, for Trilho and Estencil, cuts the brand bands.
"""
import math, os, sys, json
import pathops
from pathops import Path, PathOp, LineCap, LineJoin
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.pens.cu2quPen import Cu2QuPen
from fontTools.pens.areaPen import AreaPen
from fontTools.pens.reverseContourPen import ReverseContourPen
from fontTools.pens.recordingPen import RecordingPen

UPM, CAP, XH, ASC, DESC = 1000, 710, 540, 756, -200
SQ = 1.12   # squareness of the curves: 1 is a circle, above it the rounds get shoulders (Geist, Inter)
OUT = os.path.dirname(os.path.abspath(__file__))

# ---------- path helpers (centre lines) ----------
def P(*pts):
    return [('M', pts[0])] + [('L', p) for p in pts[1:]]

def _lerp(p, q, t): return (p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t)
def _split(c, t):
    p0, p1, p2, p3 = c
    a, b, d = _lerp(p0, p1, t), _lerp(p1, p2, t), _lerp(p2, p3, t)
    e, f = _lerp(a, b, t), _lerp(b, d, t)
    g = _lerp(e, f, t)
    return (p0, a, e, g), (g, f, d, p3)
def _sub(c, u0, u1):
    if u1 < 1: c = _split(c, u1)[0]
    if u0 > 0: c = _split(c, u0 / u1 if u1 else 0)[1]
    return c
def E(x0, y0, x1, y1, a0, a1):
    """Arc of a squarish ellipse inside the box, from angle a0 to a1 (degrees, counter-clockwise positive)."""
    cx, cy, rx, ry = (x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2, (y1 - y0) / 2
    K = 0.5522847 * SQ
    pt = lambda d: (cx + rx * math.cos(math.radians(d)), cy + ry * math.sin(math.radians(d)))
    dv = lambda d: (-rx * math.sin(math.radians(d)), ry * math.cos(math.radians(d)))
    lo, hi = min(a0, a1), max(a0, a1)
    pieces, q = [], math.floor(lo / 90.0)
    while q * 90 < hi - 1e-9:
        qa = q * 90
        s, e = max(lo, qa), min(hi, qa + 90)
        if e - s > 1e-6:
            p0, p3, d0, d3 = pt(qa), pt(qa + 90), dv(qa), dv(qa + 90)
            quarter = (p0, (p0[0] + K * d0[0], p0[1] + K * d0[1]), (p3[0] - K * d3[0], p3[1] - K * d3[1]), p3)
            pieces.append(_sub(quarter, (s - qa) / 90.0, (e - qa) / 90.0))
        q += 1
    if a1 < a0: pieces = [tuple(reversed(c)) for c in reversed(pieces)]
    out = [('M', pieces[0][0])]
    for c in pieces: out.append(('C', c[1], c[2], c[3]))
    return out

def O(x0, y0, x1, y1):
    return E(x0, y0, x1, y1, 0, 360) + [('Z',)]

def J(*parts):
    out = []
    for part in parts:
        for i, seg in enumerate(part):
            if seg[0] == 'M' and out:
                last = end(out)
                if abs(last[0] - seg[1][0]) + abs(last[1] - seg[1][1]) > 0.5:
                    out.append(('L', seg[1]))
            else:
                out.append(seg)
    return out

def end(part):
    for seg in reversed(part):
        if seg[0] != 'Z':
            return seg[-1]

def start(part):
    return part[0][1]

def rot180(part, cx, cy):
    f = lambda p: (2 * cx - p[0], 2 * cy - p[1])
    return [(s[0],) + tuple(f(p) for p in s[1:]) for s in part]

def mirror(part, cx):
    f = lambda p: (2 * cx - p[0], p[1])
    return [(s[0],) + tuple(f(p) for p in s[1:]) for s in part]

class Shape:
    def __init__(self):
        self.strokes, self.dots, self.rings, self.cuts = [], [], [], []
    def s(self, part, k=1.0, ext=(True, True), clip=True, zone=None):
        """ext: lengthen a straight end so that it finishes flat on the guide; clip: cut the stroke at the glyph zone;
        zone: this stroke's own (bottom, top) instead of the glyph's."""
        self.strokes.append((part, k, ext, clip, zone)); return self
    def cut(self, x0, y0, x1, y1):
        """A box taken out of the letter: it turns the end of a curve into a horizontal terminal (as in Inter, Geist)."""
        if y1 - y0 > 4 and x1 - x0 > 4: self.cuts.append((x0, y0, x1, y1))
        return self
    def dot(self, x, y, r):
        self.dots.append((x, y, r)); return self
    def add(self, other):
        self.strokes += other.strokes; self.dots += other.dots; self.cuts += other.cuts; return self

class G:
    """Centre-line guides for one glyph at one weight."""
    def __init__(self, w, W):
        self.w, self.W = w, W
        self.l, self.r, self.cx = w / 2, W - w / 2, W / 2
        self.b, self.t, self.m = w / 2, CAP - w / 2, CAP / 2
        self.x, self.a, self.d = XH - w / 2, ASC - w / 2, DESC + w / 2
        self.xm = XH / 2
        self.nr = w * 0.60            # node radius
        self.dy = XH + 58 + self.nr   # centre of the i/j node
        self.dl, self.dr = self.l + w * 0.26, self.r - w * 0.26   # where a diagonal ends, so that its flat foot stays inside the width

def bowl(l, y0, y1, xr):
    rad = (y1 - y0) / 2
    return J(P((l, y1), (xr - rad, y1)), E(xr - 2 * rad, y0, xr, y1, 90, -90), P((xr - rad, y0), (l, y0)))

# ---------- capitals ----------
def cA(g):
    yb = g.b + (g.t - g.b) * 0.30
    fx = lambda y: (y - g.b) / (g.t - g.b)
    xl, xr = g.dl + (g.cx - g.dl) * fx(yb), g.dr - (g.dr - g.cx) * fx(yb)
    return Shape().s(P((g.dl, g.b), (g.cx, g.t), (g.dr, g.b))).s(P((xl, yb), (xr, yb)), 1.0, (False, False))
def cB(g):
    y0 = g.b + (g.t - g.b) * 0.52
    return Shape().s(P((g.l, g.b), (g.l, g.t))).s(bowl(g.l, y0, g.t, g.r - g.w * 0.22)).s(bowl(g.l, g.b, y0, g.r))
FAR = 4000
def cC(g):
    cy, ry = (g.b + g.t) / 2, (g.t - g.b) / 2
    return Shape().s(E(g.l, g.b, g.r, g.t, 14, 346)).cut(g.cx, cy - 0.46 * ry, FAR, cy + 0.46 * ry)
def cD(g): return Shape().s(P((g.l, g.b), (g.l, g.t))).s(bowl(g.l, g.b, g.t, g.r))
def node_arm(g, shape, far):
    """The brand detail: the middle arm stops short and ends in a detached node, as in the logo."""
    nr = g.w * 0.55
    cx = g.l + (g.r - g.l) * far
    arm = cx - nr - g.w * 0.42 - g.w / 2
    return shape.s(P((g.l, g.m), (max(arm, g.l + 1), g.m))).dot(cx, g.m, nr)
def cE(g): return Shape().s(P((g.r, g.t), (g.l, g.t), (g.l, g.b), (g.r, g.b))).s(P((g.l, g.m), (g.l + (g.r - g.l) * 0.84, g.m)))
def cF(g): return Shape().s(P((g.r, g.t), (g.l, g.t), (g.l, g.b))).s(P((g.l, g.m), (g.l + (g.r - g.l) * 0.80, g.m)))
def cG(g):
    cy, ry = (g.b + g.t) / 2, (g.t - g.b) / 2
    return Shape().s(J(E(g.l, g.b, g.r, g.t, 14, 360), P((g.r, g.m), (g.cx + 15, g.m)))).cut(g.cx, g.m + g.w / 2 + 1, FAR, cy + 0.46 * ry)
def cH(g): return Shape().s(P((g.l, g.b), (g.l, g.t))).s(P((g.r, g.b), (g.r, g.t))).s(P((g.l, g.m), (g.r, g.m)))
def cI(g): return Shape().s(P((g.cx, g.b), (g.cx, g.t)))
def cJ(g):
    rad = (g.r - g.l) / 2
    return Shape().s(J(P((g.r, g.t), (g.r, g.b + rad)), E(g.l, g.b, g.r, g.b + 2 * rad, 0, -165)))
def cK(g):
    v = (g.l + g.w * 0.3, g.m + 8)
    return Shape().s(P((g.l, g.b), (g.l, g.t))).s(P(v, (g.dr, g.t)), 1.0, (False, True)).s(P(v, (g.dr, g.b)), 1.0, (False, True))
def cL(g): return Shape().s(P((g.l, g.t), (g.l, g.b), (g.r, g.b)))
def cM(g): return Shape().s(P((g.l, g.b), (g.l, g.t), (g.cx, g.b + (g.t - g.b) * 0.22), (g.r, g.t), (g.r, g.b)))
def cN(g): return Shape().s(P((g.l, g.b), (g.l, g.t), (g.r, g.b), (g.r, g.t)))
def cO(g): return Shape().s(O(g.l, g.b, g.r, g.t))
def cP(g):
    y0 = g.b + (g.t - g.b) * 0.42
    return Shape().s(P((g.l, g.b), (g.l, g.t))).s(bowl(g.l, y0, g.t, g.r))
def cQ(g): return Shape().s(O(g.l, g.b, g.r, g.t)).s(P((g.cx + 30, g.b + 170), (g.r, g.b)), 1.0, (False, True))
def cR(g):
    y0 = g.b + (g.t - g.b) * 0.44
    return Shape().s(P((g.l, g.b), (g.l, g.t))).s(bowl(g.l, y0, g.t, g.r)).s(P((g.cx - 10, y0), (g.r, g.b)), 1.0, (False, True))
def sS(l, b, r, t):
    ym, ins = b + (t - b) * 0.52, (r - l) * 0.035
    return J(E(l + ins, ym, r - ins, t, 8, 270), E(l, b, r, ym, 90, -172))
def s_shape(g, t):
    ym, cx = g.b + (t - g.b) * 0.52, (g.l + g.r) / 2
    cyT, ryT, cyB, ryB = (ym + t) / 2, (t - ym) / 2, (g.b + ym) / 2, (ym - g.b) / 2
    return (Shape().s(sS(g.l, g.b, g.r, t)).cut(cx, ym + g.w / 2 + 1, FAR, cyT + 0.34 * ryT)
            .cut(-FAR, cyB - 0.34 * ryB, cx, ym - g.w / 2 - 1))
def cS(g): return s_shape(g, g.t)
def cT(g): return Shape().s(P((g.l, g.t), (g.r, g.t))).s(P((g.cx, g.t), (g.cx, g.b)))
def cU(g):
    rad = (g.r - g.l) / 2
    return Shape().s(J(P((g.l, g.t), (g.l, g.b + rad)), E(g.l, g.b, g.r, g.b + 2 * rad, 180, 360), P((g.r, g.b + rad), (g.r, g.t))))
def cV(g): return Shape().s(P((g.dl, g.t), (g.cx, g.b), (g.dr, g.t)))
def cW(g):
    q = (g.dr - g.dl) / 4
    return Shape().s(P((g.dl, g.t), (g.dl + q, g.b), (g.cx, g.b + (g.t - g.b) * 0.78), (g.dr - q, g.b), (g.dr, g.t)))
def cX(g): return Shape().s(P((g.dl, g.t), (g.dr, g.b))).s(P((g.dr, g.t), (g.dl, g.b)))
def cY(g): return Shape().s(P((g.dl, g.t), (g.cx, g.m - 30), (g.dr, g.t))).s(P((g.cx, g.m - 30), (g.cx, g.b)))
def cZ(g): return Shape().s(P((g.l, g.t), (g.r, g.t), (g.l, g.b), (g.r, g.b)))

# ---------- lowercase ----------
def lbowl(g): return O(g.l, g.b, g.r, g.x)
def la(g):
    # two-storey a: easier to tell from o, d and q in running text
    hb, R = (g.x - g.b) * 0.60, (g.x - g.b) * 0.30
    hl = g.l + (g.r - g.l) * 0.08
    y0, y1 = g.b + hb + g.w / 2 + 1, g.x - R + 0.34 * R
    flat = y1 - y0 > g.w * 0.25     # room for a horizontal terminal above the bowl; heavy weights keep the square cut
    top = E(hl, g.x - 2 * R, g.r, g.x, 0, 174 if flat else 156)
    s = Shape().s(O(g.l, g.b, g.r, g.b + hb)).s(J(P((g.r, g.b), (g.r, g.x - R)), top))
    return s.cut(-FAR, y0, (hl + g.r) / 2, y1) if flat else s
def lb(g): return Shape().s(lbowl(g)).s(P((g.l, g.a), (g.l, g.b)))
def lc(g):
    cy, ry = (g.b + g.x) / 2, (g.x - g.b) / 2
    return Shape().s(E(g.l, g.b, g.r, g.x, 14, 346)).cut(g.cx, cy - 0.46 * ry, FAR, cy + 0.46 * ry)
def ld(g): return Shape().s(lbowl(g)).s(P((g.r, g.a), (g.r, g.b)))
def le(g):
    # the bar sits a little above the middle and is lighter than the stem, so the lower counter stays open when bold
    ym, bk = g.b + (g.x - g.b) * 0.56, 0.82
    ry = (g.x - g.b) / 2
    top = ym - g.w * bk / 2 - 1
    ycut = min(top - max(40, 0.22 * ry), (g.b + g.x) / 2 - 0.42 * ry)
    return Shape().s(P((g.l, ym), (g.r, ym)), bk, (True, False)).s(E(g.l, g.b, g.r, g.x, 0, 344)).cut(g.cx, ycut, FAR, top)
def lf(g):
    xs = g.W * 0.38; rad = (g.r - xs) * 0.72
    return Shape().s(J(P((xs, g.b), (xs, g.a - rad)), E(xs, g.a - 2 * rad, xs + 2 * rad, g.a, 180, 90), P((xs + rad, g.a), (g.r, g.a)))).s(P((g.l, g.x), (g.r - 8, g.x)))
def lg(g):
    rad = (g.r - g.l) / 2
    return Shape().s(lbowl(g)).s(J(P((g.r, g.x), (g.r, g.d + rad)), E(g.l, g.d, g.r, g.d + 2 * rad, 0, -90), P((g.cx, g.d), (g.l + g.w * 0.2, g.d))))
def arch(g, l, r):
    ry = min((r - l) / 2, (g.x - g.b) * 0.5)
    return J(P((l, g.x - ry)), E(l, g.x - 2 * ry, r, g.x, 180, 0), P((r, g.x - ry), (r, g.b)))
def lh(g): return Shape().s(P((g.l, g.b), (g.l, g.a))).s(arch(g, g.l, g.r))
def ldotless(g): return Shape().s(P((g.cx, g.b), (g.cx, g.x)))
def li(g): return ldotless(g).dot(g.cx, g.dy, g.nr)
def ljdotless(g):
    xs = g.r; rad = (xs - g.l) * 0.72
    return Shape().s(J(P((xs, g.x), (xs, g.d + rad)), E(xs - 2 * rad, g.d, xs, g.d + 2 * rad, 0, -90), P((xs - rad, g.d), (g.l, g.d))))
def lj(g): return ljdotless(g).dot(g.r, g.dy, g.nr)
def lk(g):
    v = (g.l + g.w * 0.3, g.xm + 6)
    return Shape().s(P((g.l, g.b), (g.l, g.a))).s(P(v, (g.dr, g.x)), 1.0, (False, True), True, (0, XH)).s(P(v, (g.dr, g.b)), 1.0, (False, True), True, (0, XH))
def ll(g):
    # a tail tells l from I and 1
    rad = (g.r - g.l) * 0.72
    return Shape().s(J(P((g.l, g.a), (g.l, g.b + rad)), E(g.l, g.b, g.l + 2 * rad, g.b + 2 * rad, 180, 270), P((g.l + rad, g.b), (g.r, g.b))))
def lm(g): return Shape().s(P((g.l, g.b), (g.l, g.x))).s(arch(g, g.l, g.cx)).s(arch(g, g.cx, g.r))
def ln(g): return Shape().s(P((g.l, g.b), (g.l, g.x))).s(arch(g, g.l, g.r))
def lo(g): return Shape().s(lbowl(g))
def lp(g): return Shape().s(lbowl(g)).s(P((g.l, g.x), (g.l, g.d)))
def lq(g): return Shape().s(lbowl(g)).s(P((g.r, g.x), (g.r, g.d)))
def lr(g):
    rx = (g.r - g.l) * 0.78; ry = min(rx * 1.05, (g.x - g.b) * 0.5)
    return Shape().s(P((g.l, g.b), (g.l, g.x))).s(J(P((g.l, g.x - ry)), E(g.l, g.x - 2 * ry, g.l + 2 * rx, g.x, 180, 90), P((g.l + rx, g.x), (g.r, g.x))))
def ls(g): return s_shape(g, g.x)
def lt(g):
    xs = g.W * 0.38; rad = (g.r - xs) * 0.72
    return Shape().s(J(P((xs, g.x + 140), (xs, g.b + rad)), E(xs, g.b, xs + 2 * rad, g.b + 2 * rad, 180, 270), P((xs + rad, g.b), (g.r, g.b)))).s(P((g.l, g.x), (g.r - 6, g.x)))
def lu(g):
    rad = min((g.r - g.l) / 2, (g.x - g.b) * 0.5)
    return Shape().s(J(P((g.l, g.x), (g.l, g.b + rad)), E(g.l, g.b, g.r, g.b + 2 * rad, 180, 360), P((g.r, g.b + rad), (g.r, g.x)))).s(P((g.r, g.x), (g.r, g.b)))
def lv(g): return Shape().s(P((g.dl, g.x), (g.cx, g.b), (g.dr, g.x)))
def lw(g):
    q = (g.dr - g.dl) / 4
    return Shape().s(P((g.dl, g.x), (g.dl + q, g.b), (g.cx, g.x), (g.dr - q, g.b), (g.dr, g.x)))
def lx(g): return Shape().s(P((g.dl, g.x), (g.dr, g.b))).s(P((g.dr, g.x), (g.dl, g.b)))
def ly(g):
    xd = g.cx - (g.dr - g.cx) * (g.b - g.d) / (g.x - g.b)
    return Shape().s(P((g.dl, g.x), (g.cx, g.b)), 1.0, (True, False)).s(P((g.dr, g.x), (xd, g.d)))
def lz(g): return Shape().s(P((g.l, g.x), (g.r, g.x), (g.l, g.b), (g.r, g.b)))

# ---------- digits ----------
def d0(g): return Shape().s(O(g.l, g.b, g.r, g.t)).s(P((g.cx - 58, g.m - 100), (g.cx + 58, g.m + 100)), 0.8, (False, False))
def d1(g): return Shape().s(P((g.l + 30, g.t - 150), (g.cx + 10, g.t), (g.cx + 10, g.b))).s(P((g.l + 30, g.b), (g.r - 10, g.b)))
def d2(g):
    R = (g.r - g.l) / 2
    arc = E(g.l, g.t - 2 * R, g.r, g.t, 155, -42)
    return Shape().s(J(arc, P(end(arc), (g.l, g.b), (g.r, g.b))))
def d3(g):
    mm = g.b + (g.t - g.b) * 0.53
    return Shape().s(J(E(g.l + 26, mm, g.r - 26, g.t, 150, -90), E(g.l, g.b, g.r, mm, 90, -150)))
def d4(g):
    xs, yb = g.r - 120, g.b + 205
    return Shape().s(P((xs, g.b), (xs, g.t), (g.l, yb), (g.r, yb)))
def d5(g):
    hb = (g.t - g.b) * 0.63
    arc = E(g.l, g.b, g.r, g.b + hb, 138, -150)
    return Shape().s(J(P((g.r - 20, g.t), (g.l + 40, g.t), start(arc)), arc))
def six(g):
    hb = (g.t - g.b) * 0.61; cy = g.b + hb / 2; rx = (g.r - g.l) * 0.66
    return [O(g.l, g.b, g.r, g.b + hb), E(g.l, cy - (g.t - cy), g.l + 2 * rx, g.t, 180, 68)]
def d6(g):
    s = Shape()
    for part in six(g): s.s(part)
    return s
def d7(g): return Shape().s(P((g.l, g.t), (g.r, g.t), (g.l + 130, g.b)))
def d8(g):
    mm = g.b + (g.t - g.b) * 0.54
    return Shape().s(O(g.l + 26, mm, g.r - 26, g.t)).s(O(g.l, g.b, g.r, mm))
def d9(g):
    s = Shape()
    for part in six(g): s.s(rot180(part, g.cx, (g.b + g.t) / 2))
    return s

# ---------- punctuation and symbols ----------
def period(g): return Shape().dot(g.cx, g.nr, g.nr)
def comma(g): return Shape().dot(g.cx, g.nr, g.nr).s(P((g.cx + g.nr * 0.35, g.nr * 0.5), (g.cx - g.nr * 0.7, -135)), 0.62)
def colon(g): return Shape().dot(g.cx, g.nr, g.nr).dot(g.cx, XH - g.nr, g.nr)
def semicolon(g): return comma(g).dot(g.cx, XH - g.nr, g.nr)
def exclam(g): return Shape().s(P((g.cx, g.t), (g.cx, 2 * g.nr + 100))).dot(g.cx, g.nr, g.nr)
def question(g):
    R = (g.r - g.l) / 2
    return Shape().s(J(E(g.l, g.t - 2 * R, g.r, g.t, 165, -90), P((g.cx, g.t - 2 * R), (g.cx, 2 * g.nr + 100)))).dot(g.cx, g.nr, g.nr)
def hbar(y): return lambda g: Shape().s(P((g.l, y), (g.r, y)))
def underscore(g): return Shape().s(P((0, -90), (g.W, -90)))
def parenl(g):
    Wr = (g.r - g.l) * 1.7
    return Shape().s(E(g.l, -200, g.l + 2 * Wr, 840, 124, 236), 0.86)
def parenr(g):
    Wr = (g.r - g.l) * 1.7
    return Shape().s(E(g.r - 2 * Wr, -200, g.r, 840, 56, -56), 0.86)
def bracketl(g): return Shape().s(P((g.r, 770), (g.l, 770), (g.l, -150), (g.r, -150)))
def bracketr(g): return Shape().s(P((g.l, 770), (g.r, 770), (g.r, -150), (g.l, -150)))
def bracel(g): return Shape().s(P((g.r, 770), (g.cx, 770), (g.cx, -150), (g.r, -150))).s(P((g.cx, 310), (g.l, 310)))
def bracer(g): return Shape().s(P((g.l, 770), (g.cx, 770), (g.cx, -150), (g.l, -150))).s(P((g.cx, 310), (g.r, 310)))
def slash(g): return Shape().s(P((g.l, -150), (g.r, 770)))
def backslash(g): return Shape().s(P((g.r, -150), (g.l, 770)))
def pipe(g): return Shape().s(P((g.cx, -170), (g.cx, 790)))
def quotesingle(g): return Shape().s(P((g.cx, CAP - 30), (g.cx, CAP - 200)), 0.8)
def quotedbl(g): return Shape().s(P((g.l + 10, CAP - 30), (g.l + 10, CAP - 200)), 0.8).s(P((g.r - 10, CAP - 30), (g.r - 10, CAP - 200)), 0.8)
def curly(g, x, up=False):
    y = CAP - g.nr - 10
    if up: return Shape().dot(x, y - 120, g.nr * 0.9).s(P((x - g.nr * 0.3, y - 110), (x + g.nr * 0.75, y + 25)), 0.6)
    return Shape().dot(x, y, g.nr * 0.9).s(P((x + g.nr * 0.3, y - 10), (x - g.nr * 0.75, y - 145)), 0.6)
def quoteright(g): return curly(g, g.cx)
def quoteleft(g): return curly(g, g.cx, True)
def quotedblright(g): return curly(g, g.cx - g.nr * 1.35).add(curly(g, g.cx + g.nr * 1.35))
def quotedblleft(g): return curly(g, g.cx - g.nr * 1.35, True).add(curly(g, g.cx + g.nr * 1.35, True))
def grave(g): return Shape().s(P((g.l, CAP), (g.r, CAP - 150)), 0.8)
def plus(g):
    h = (g.r - g.l) / 2
    return Shape().s(P((g.l, 330), (g.r, 330))).s(P((g.cx, 330 - h), (g.cx, 330 + h)))
def equal(g): return Shape().s(P((g.l, 240), (g.r, 240))).s(P((g.l, 420), (g.r, 420)))
def less(g): return Shape().s(P((g.r, 520), (g.l, 330), (g.r, 140)))
def greater(g): return Shape().s(P((g.l, 520), (g.r, 330), (g.l, 140)))
def gequal(g): return Shape().s(P((g.l, 600), (g.r, 440), (g.l, 280))).s(P((g.l, 130), (g.r, 130)))
def asterisk(g):
    cy, R, s = CAP - 150, 120, Shape()
    for a in (90, 210, 330):
        s.s(P((g.cx, cy), (g.cx + R * math.cos(math.radians(a)), cy + R * math.sin(math.radians(a)))), 0.75)
    for a in (30, 150, 270):
        s.s(P((g.cx, cy), (g.cx + R * math.cos(math.radians(a)), cy + R * math.sin(math.radians(a)))), 0.75)
    return s
def numbersign(g):
    a, b2 = g.l + (g.r - g.l) * 0.27, g.l + (g.r - g.l) * 0.73
    return Shape().s(P((a + 25, g.t), (a - 25, g.b)), 0.8).s(P((b2 + 25, g.t), (b2 - 25, g.b)), 0.8).s(P((g.l, 230), (g.r, 230)), 0.8).s(P((g.l, 470), (g.r, 470)), 0.8)
def at(g):
    k, m = 0.72, g.m - 40
    ix0, ix1 = g.cx - 150, g.cx + 95
    hook = J(P((ix1, m + 135), (ix1, m - 60)), E(ix1, m - 150, g.r, m + 30, 180, 360))
    return Shape().s(O(ix0, m - 135, ix1, m + 135), k).s(J(hook, E(g.l, g.b - 110, g.r, g.t, 0, 318)), k)
def ampersand(g):
    mm = g.b + (g.t - g.b) * 0.55
    return Shape().s(O(g.l + 75, mm, g.r - 150, g.t)).s(J(E(g.l, g.b, g.r - 70, mm, 90, 335), P((g.r, g.b + 250))))
def percent(g):
    R = 100
    return Shape().s(O(g.l, g.t - 2 * R, g.l + 2 * R, g.t), 0.72).s(O(g.r - 2 * R, g.b, g.r, g.b + 2 * R), 0.72).s(P((g.l + 70, g.b), (g.r - 70, g.t)), 0.8)
def dollar(g): return Shape().s(sS(g.l, g.b, g.r, g.t)).s(P((g.cx, g.b - 100), (g.cx, g.t + 100)), 0.62)
def tilde(g):
    return Shape().s(J(E(g.l, 250, g.cx, 410, 180, 0), E(g.cx, 250, g.r, 410, 180, 360)), 0.8)
def caret(g): return Shape().s(P((g.l, CAP - 250), (g.cx, CAP - 40), (g.r, CAP - 250)), 0.8)
def middot(g): return Shape().dot(g.cx, 330, g.nr)
def bullet(g): return Shape().dot(g.cx, 330, g.nr * 1.5)
def ellipsis(g):
    s = Shape()
    for i in range(3): s.dot(g.nr + i * (g.W - 2 * g.nr) / 2, g.nr, g.nr)
    return s
def multiply(g): return Shape().s(P((g.l, 170), (g.r, 490))).s(P((g.r, 170), (g.l, 490)))
def arrowright(g): return Shape().s(P((g.l, 330), (g.r, 330))).s(P((g.r - 170, 500), (g.r, 330), (g.r - 170, 160)))
def arrowleft(g): return Shape().s(P((g.l, 330), (g.r, 330))).s(P((g.l + 170, 500), (g.l, 330), (g.l + 170, 160)))
def check(g): return Shape().s(P((g.l, 320), (g.l + (g.r - g.l) * 0.36, 110), (g.r, 590)))
def cross(g): return Shape().s(P((g.l, 110), (g.r, 590))).s(P((g.r, 110), (g.l, 590)))
def blackcircle(g): return Shape().dot(g.cx, 340, g.W / 2 - 20)
def whitecircle(g): return Shape().s(O(g.l + 20, 340 - (g.W / 2 - 20 - g.w / 2), g.r - 20, 340 + (g.W / 2 - 20 - g.w / 2)))
def restored(g):
    arc = E(g.l, 90, g.r, 590, 150, 415)
    ex, ey = end(arc)
    cx, cy, rx, ry = (g.l + g.r) / 2, 340, (g.r - g.l) / 2, 250
    a = math.radians(415)
    tx, ty = -rx * math.sin(a), ry * math.cos(a)
    n = math.hypot(tx, ty); tx, ty = tx / n, ty / n
    L, tips = 150, []
    for da in (150, -150):
        c, si = math.cos(math.radians(da)), math.sin(math.radians(da))
        tips.append((ex + (tx * c - ty * si) * L, ey + (tx * si + ty * c) * L))
    return Shape().s(arc).s(P(tips[0], (ex, ey), tips[1]))
# tree pieces fill the whole line box so that they connect
def tvert(g): return Shape().s(P((g.W / 2, -260), (g.W / 2, 980)))
def thoriz(g): return Shape().s(P((0, XH / 2), (g.W, XH / 2)))
def ttee(g): return Shape().s(P((g.W / 2, -260), (g.W / 2, 980))).s(P((g.W / 2, XH / 2), (g.W, XH / 2)))
def tcorner(g): return Shape().s(P((g.W / 2, 980), (g.W / 2, XH / 2), (g.W, XH / 2)))

# ---------- accents ----------
def acc(kind, case):
    def f(g):
        y0 = (XH if case == 'l' else CAP) + 62
        cx, s, k = g.cx, Shape(), 0.78
        if kind == 'acute': s.s(P((cx - 45, y0 + 10), (cx + 55, y0 + 125)), k, (True, True), False)
        elif kind == 'grave': s.s(P((cx + 45, y0 + 10), (cx - 55, y0 + 125)), k, (True, True), False)
        elif kind == 'circ': s.s(P((cx - 85, y0 + 15), (cx, y0 + 120), (cx + 85, y0 + 15)), k, (True, True), False)
        elif kind == 'tilde': s.s(J(E(cx - 100, y0 + 25, cx, y0 + 115, 180, 0), E(cx, y0 + 25, cx + 100, y0 + 115, 180, 360)), k * 0.9, (True, True), False)
        elif kind == 'dier': s.dot(cx - 75, y0 + 60, g.nr * 0.85).dot(cx + 75, y0 + 60, g.nr * 0.85)
        elif kind == 'ced': s.s(P((cx + 12, -5), (cx - 45, -165)), 0.7, (False, True), False)
        return s
    return f
def compose(base, accent):
    return lambda g: base(g).add(accent(g))

# ---------- glyph table: name: (codepoints, width at Bold or None for one stroke, function, left, right, class) ----------
# side bearings: s straight stem, r round, d diagonal, o open, z none
T = {}
def add(name, cps, W, fn, lsb, rsb, cls):
    T[name] = (cps if isinstance(cps, list) else [cps], W, fn, lsb, rsb, cls)

caps = [('A', 620, cA, 'd', 'd'), ('B', 540, cB, 's', 'r'), ('C', 610, cC, 'r', 'o'), ('D', 590, cD, 's', 'r'), ('E', 490, cE, 's', 'o'),
        ('F', 470, cF, 's', 'o'), ('G', 640, cG, 'r', 's'), ('H', 590, cH, 's', 's'), ('I', None, cI, 's', 's'), ('J', 410, cJ, 'o', 's'),
        ('K', 550, cK, 's', 'd'), ('L', 440, cL, 's', 'o'), ('M', 730, cM, 's', 's'), ('N', 610, cN, 's', 's'), ('O', 665, cO, 'r', 'r'),
        ('P', 520, cP, 's', 'r'), ('Q', 665, cQ, 'r', 'r'), ('R', 545, cR, 's', 'd'), ('S', 520, cS, 'r', 'r'), ('T', 530, cT, 'o', 'o'),
        ('U', 590, cU, 's', 's'), ('V', 590, cV, 'd', 'd'), ('W', 820, cW, 'd', 'd'), ('X', 550, cX, 'd', 'd'), ('Y', 550, cY, 'd', 'd'), ('Z', 530, cZ, 'o', 'o')]
for n, W, fn, a, b2 in caps: add(n, ord(n), W, fn, a, b2, 'U')
lows = [('a', 455, la, 'r', 's'), ('b', 490, lb, 's', 'r'), ('c', 455, lc, 'r', 'o'), ('d', 490, ld, 'r', 's'), ('e', 490, le, 'r', 'r'),
        ('f', 320, lf, 'o', 'o'), ('g', 490, lg, 'r', 's'), ('h', 470, lh, 's', 's'), ('i', None, li, 's', 's'), ('j', 240, lj, 'z', 's'),
        ('k', 440, lk, 's', 'd'), ('l', 215, ll, 's', 'o'), ('m', 720, lm, 's', 's'), ('n', 470, ln, 's', 's'), ('o', 505, lo, 'r', 'r'),
        ('p', 490, lp, 's', 'r'), ('q', 490, lq, 'r', 's'), ('r', 300, lr, 's', 'o'), ('s', 410, ls, 'r', 'r'), ('t', 320, lt, 'o', 'o'),
        ('u', 470, lu, 's', 's'), ('v', 450, lv, 'd', 'd'), ('w', 670, lw, 'd', 'd'), ('x', 440, lx, 'd', 'd'), ('y', 450, ly, 'd', 'd'), ('z', 410, lz, 'o', 'o')]
for n, W, fn, a, b2 in lows: add(n, ord(n), W, fn, a, b2, 'l')
add('dotlessi', 0x131, None, ldotless, 's', 's', 'l')
names = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine']
for i, fn in enumerate([d0, d1, d2, d3, d4, d5, d6, d7, d8, d9]): add(names[i], 0x30 + i, 540, fn, 'n', 'n', 'U')
punct = [('period', 0x2E, 'node', period), ('comma', 0x2C, 'node', comma), ('colon', 0x3A, 'node', colon), ('semicolon', 0x3B, 'node', semicolon),
         ('exclam', 0x21, None, exclam), ('question', 0x3F, 420, question), ('hyphen', [0x2D, 0x2010], 320, hbar(XH / 2)), ('endash', 0x2013, 500, hbar(XH / 2)),
         ('emdash', 0x2014, 820, hbar(XH / 2)), ('minus', 0x2212, 480, hbar(330)), ('underscore', 0x5F, 520, underscore), ('parenleft', 0x28, 250, parenl),
         ('parenright', 0x29, 250, parenr), ('bracketleft', 0x5B, 260, bracketl), ('bracketright', 0x5D, 260, bracketr), ('braceleft', 0x7B, 320, bracel),
         ('braceright', 0x7D, 320, bracer), ('slash', 0x2F, 400, slash), ('backslash', 0x5C, 400, backslash), ('bar', 0x7C, None, pipe),
         ('quotesingle', 0x27, None, quotesingle), ('quotedbl', 0x22, 250, quotedbl), ('quoteright', 0x2019, 'node', quoteright), ('quoteleft', 0x2018, 'node', quoteleft),
         ('quotedblright', 0x201D, 'node2', quotedblright), ('quotedblleft', 0x201C, 'node2', quotedblleft), ('grave', 0x60, 240, grave), ('plus', 0x2B, 480, plus),
         ('equal', 0x3D, 480, equal), ('less', 0x3C, 440, less), ('greater', 0x3E, 440, greater), ('greaterequal', 0x2265, 460, gequal), ('asterisk', 0x2A, 330, asterisk),
         ('numbersign', 0x23, 580, numbersign), ('at', 0x40, 840, at), ('ampersand', 0x26, 640, ampersand), ('percent', 0x25, 680, percent), ('dollar', 0x24, 520, dollar),
         ('asciitilde', 0x7E, 480, tilde), ('asciicircum', 0x5E, 420, caret), ('periodcentered', 0xB7, 'node', middot), ('bullet', 0x2022, 'node3', bullet),
         ('ellipsis', 0x2026, 'node6', ellipsis), ('multiply', 0xD7, 420, multiply), ('arrowright', 0x2192, 640, arrowright), ('arrowleft', 0x2190, 640, arrowleft),
         ('checkmark', 0x2713, 580, check), ('ballotx', 0x2717, 520, cross), ('blackcircle', 0x25CF, 520, blackcircle), ('whitecircle', 0x25CB, 520, whitecircle),
         ('restored', 0x21BA, 600, restored)]
for n, cp, W, fn in punct: add(n, cp, W, fn, 'p', 'p', 'P')
for n, cp, fn in [('boxvert', 0x2502, tvert), ('boxhoriz', 0x2500, thoriz), ('boxtee', 0x251C, ttee), ('boxcorner', 0x2514, tcorner)]: add(n, cp, 600, fn, 'z', 'z', 'T')
ACC = {'acute': 'acute', 'grave': 'grave', 'circumflex': 'circ', 'tilde': 'tilde', 'dieresis': 'dier', 'cedilla': 'ced'}
comp = {'A': ['grave', 'acute', 'circumflex', 'tilde'], 'E': ['acute', 'circumflex'], 'I': ['acute'], 'O': ['acute', 'circumflex', 'tilde'], 'U': ['acute', 'dieresis'], 'C': ['cedilla'], 'N': ['tilde']}
UNI = {'Agrave': 0xC0, 'Aacute': 0xC1, 'Acircumflex': 0xC2, 'Atilde': 0xC3, 'Ccedilla': 0xC7, 'Eacute': 0xC9, 'Ecircumflex': 0xCA, 'Iacute': 0xCD, 'Ntilde': 0xD1,
       'Oacute': 0xD3, 'Ocircumflex': 0xD4, 'Otilde': 0xD5, 'Uacute': 0xDA, 'Udieresis': 0xDC}
for base, accs in comp.items():
    for a in accs:
        up = base + a
        _, W, fn, l, r, _c = T[base]
        add(up, UNI[up], W, compose(fn, acc(ACC[a], 'U')), l, r, 'U')
        lo_base = base.lower(); lo_name = lo_base + a
        _, W2, fn2, l2, r2, _c2 = T['dotlessi' if lo_base == 'i' else lo_base]
        add(lo_name, UNI[up] + 0x20, W2, compose(fn2, acc(ACC[a], 'l')), l2, r2, 'l')

STYLES = {
    # stem widths follow the usual steps of a text grotesque (Inter: about 93, 108, 126, 146 per 1000);
    # ours run a little heavier in Regular because the strokes have no contrast to lose at small sizes
    'Sans-Regular': dict(family='Esteira Sans', sub='Regular', w=100, ws=0.95, sb=dict(s=72, r=47, d=38, o=35, n=47, p=49, z=0), space=272, weight=400),
    'Sans-Medium': dict(family='Esteira Sans', sub='Medium', w=120, ws=0.96, sb=dict(s=64, r=41, d=35, o=30, n=42, p=45, z=0), space=262, weight=500),
    'Sans-Bold': dict(family='Esteira Sans', sub='Bold', w=140, ws=0.97, sb=dict(s=57, r=36, d=32, o=26, n=38, p=42, z=0), space=255, weight=700),
    'Sans-Black': dict(family='Esteira Sans Black', sub='Regular', w=152, ws=1.0, sb=dict(s=52, r=33, d=30, o=23, n=35, p=40, z=0), space=250, weight=800),
}

LC_ROUND = 'a c d e g o q s aacute agrave acircumflex atilde ccedilla eacute ecircumflex oacute ocircumflex otilde'
LC_ALL = LC_ROUND + ' m n p r u v w x y z uacute udieresis ntilde'
FEA = f"""
languagesystem DFLT dflt;
languagesystem latn dflt;
@lcround = [{LC_ROUND}];
@lcall = [{LC_ALL}];
@diagU = [T V W Y];
@Aall = [A Aacute Agrave Acircumflex Atilde];
feature kern {{
    pos @diagU @lcall -62;
    pos @diagU [period comma] -80;
    pos @diagU @Aall -64;
    pos @Aall @diagU -64;
    pos @Aall [v w y] -30;
    pos [v w y] @Aall -30;
    pos L @diagU -70;
    pos L [v w y] -40;
    pos F @lcall -34;
    pos F [period comma] -90;
    pos P [period comma] -90;
    pos P @Aall -40;
    pos [r] @lcround -14;
    pos [r v w y] [period comma] -60;
    pos [f] [f t] -8;
    pos [k K X x] @lcround -22;
    pos [o e p b O D] [v w y V W Y X x] -14;
}} kern;
"""

def sk(part):
    p = Path()
    for seg in part:
        if seg[0] == 'M': p.moveTo(*seg[1])
        elif seg[0] == 'L': p.lineTo(*seg[1])
        elif seg[0] == 'C': p.cubicTo(*seg[1], *seg[2], *seg[3])
        elif seg[0] == 'Z': p.close()
    return p

def circle(x, y, r):
    """Nodes stay perfectly round: they are the steps of the logo."""
    k, p = 0.5522847 * r, Path()
    p.moveTo(x + r, y)
    p.cubicTo(x + r, y + k, x + k, y + r, x, y + r); p.cubicTo(x - k, y + r, x - r, y + k, x - r, y)
    p.cubicTo(x - r, y - k, x - k, y - r, x, y - r); p.cubicTo(x + k, y - r, x + r, y - k, x + r, y)
    p.close()
    return p

def union(paths):
    out = Path()
    for p in paths:
        out = pathops.op(out, p, PathOp.UNION, fix_winding=True)
    return out

NO_XCLIP = set('AVWXYKRQkvwxy')
ASCENDERS, DESCENDERS = set('bdfhklt'), set('gjpqy')

def _extend(p, q, amount):
    dx, dy = p[0] - q[0], p[1] - q[1]
    n = math.hypot(dx, dy) or 1
    return (p[0] + dx / n * amount, p[1] + dy / n * amount)

def _ends(part, w, ext, long):
    """Flat terminals: a straight end runs on to the guide; a curved end is cut square to the curve."""
    pts = list(part)
    if pts[-1][0] == 'Z': return pts
    def amount(p, q): return w / 2 if (abs(p[0] - q[0]) < 1 or abs(p[1] - q[1]) < 1) else long
    if ext[0] and len(pts) > 1 and pts[1][0] == 'L':
        p, q = pts[0][1], pts[1][1]
        pts[0] = ('M', _extend(p, q, amount(p, q)))
    if ext[1] and pts[-1][0] == 'L':
        q, p = pts[-2][-1], pts[-1][1]
        pts[-1] = ('L', _extend(p, q, amount(p, q)))
    return pts

def glyph_path(name, st):
    cps, W, fn, lsb, rsb, cls = T[name]
    w = st['w']
    nr = w * 0.60
    if W is None: Wg = w
    elif W == 'node': Wg = 2 * nr
    elif W == 'node2': Wg = 2 * nr * 2.4
    elif W == 'node3': Wg = 3 * nr
    elif W == 'node6': Wg = 2 * nr * 4.2
    else: Wg = W * (st['ws'] if cls != 'T' else 1.0) + (w - 132) * (0.35 if cls != 'T' else 0)
    g = G(w, Wg)
    shape = fn(g)
    zoned = cls in ('U', 'l')
    inside, outside = [], []
    for part, k, ext, clip, zone in shape.strokes:
        cut = zoned and clip
        p = sk(_ends(part, w * k, ext, w * 1.4 if cut else w * k / 2))
        p.stroke(w * k, LineCap.BUTT_CAP, LineJoin.MITER_JOIN, 10)
        p.convertConicsToQuads(0.1)
        if cut and zone:
            zb = sk(P((-3 * w, zone[0]), (Wg + 3 * w, zone[0]), (Wg + 3 * w, zone[1]), (-3 * w, zone[1])) + [('Z',)])
            p = pathops.op(p, zb, PathOp.INTERSECTION, fix_winding=True)
        (inside if cut else outside).append(p)
    body = union(inside)
    if zoned and inside:
        base = 'i' if name == 'dotlessi' else name[0]
        if cls == 'U': y0, y1 = 0, CAP
        elif base in ASCENDERS: y0, y1 = 0, ASC
        elif base in DESCENDERS: y0, y1 = DESC, XH
        else: y0, y1 = 0, XH
        x0, x1 = (-3 * w, Wg + 3 * w) if base in NO_XCLIP else (0, Wg)
        box = sk(P((x0, y0), (x1, y0), (x1, y1), (x0, y1)) + [('Z',)])
        body = pathops.op(body, box, PathOp.INTERSECTION, fix_winding=True)
    for cx0, cy0, cx1, cy1 in shape.cuts:
        body = pathops.op(body, sk(P((cx0, cy0), (cx1, cy0), (cx1, cy1), (cx0, cy1)) + [('Z',)]), PathOp.DIFFERENCE, fix_winding=True)
    full = union([body] + outside + [circle(x, y, r) for x, y, r in shape.dots])
    full.simplify(fix_winding=True)
    lb, rb = st['sb'][lsb], st['sb'][rsb]
    return full, lb, Wg + lb + rb

def to_glyph(path, dx):
    rec = RecordingPen(); path.draw(rec)
    area = AreaPen(None); rec.replay(area)
    pen = TTGlyphPen(None)
    target = Cu2QuPen(pen, 0.6)
    from fontTools.pens.transformPen import TransformPen
    tp = TransformPen(target, (1, 0, 0, 1, dx, 0))
    if area.value > 0:   # TrueType wants clockwise outer contours
        rec.replay(ReverseContourPen(tp))
    else:
        rec.replay(tp)
    return pen.glyph()

def build(key):
    st = STYLES[key]
    order = ['.notdef', 'space', 'nbspace'] + list(T.keys())
    glyphs, metrics, cmap = {}, {}, {0x20: 'space', 0xA0: 'nbspace'}
    nd = TTGlyphPen(None); nd.moveTo((60, 0)); nd.lineTo((60, 700)); nd.lineTo((440, 700)); nd.lineTo((440, 0)); nd.closePath()
    glyphs['.notdef'], metrics['.notdef'] = nd.glyph(), (500, 60)
    for n in ('space', 'nbspace'):
        glyphs[n], metrics[n] = TTGlyphPen(None).glyph(), (st['space'], 0)
    for name in T:
        path, lb, adv = glyph_path(name, st)
        gl = to_glyph(path, lb)
        glyphs[name] = gl
        metrics[name] = (int(round(adv)), 0)
        for cp in T[name][0]: cmap[cp] = name
    fb = FontBuilder(UPM, isTTF=True)
    fb.setupGlyphOrder(order)
    fb.setupCharacterMap(cmap)
    fb.setupGlyf(glyphs)
    glyf = fb.font['glyf']
    hm = {}
    for n in order:
        gl = glyf[n]; gl.recalcBounds(glyf)
        hm[n] = (metrics[n][0], getattr(gl, 'xMin', 0) if gl.numberOfContours else 0)
    fb.setupHorizontalMetrics(hm)
    fb.setupHorizontalHeader(ascent=980, descent=-260)
    full = f"{st['family']} {st['sub']}"
    fb.setupNameTable({'familyName': st['family'], 'styleName': st['sub'], 'uniqueFontIdentifier': f"Esteira:{key}:0.1", 'fullName': full,
                       'psName': full.replace(' ', '') if st['sub'] != 'Regular' else st['family'].replace(' ', '') + '-Regular', 'version': 'Version 0.100',
                       'licenseDescription': 'Part of the esteira brand. MIT.'})
    fb.setupOS2(sTypoAscender=980, sTypoDescender=-260, sTypoLineGap=0, usWinAscent=1000, usWinDescent=280, sxHeight=XH, sCapHeight=CAP,
                usWeightClass=st['weight'], fsSelection=0x20 if st['sub'] == 'Bold' else 0x40, achVendID='ESTR')
    fb.setupPost()
    if st['sub'] == 'Bold': fb.font['head'].macStyle = 1
    from fontTools.feaLib.builder import addOpenTypeFeaturesFromString
    addOpenTypeFeaturesFromString(fb.font, FEA)
    out = os.path.join(OUT, f"Esteira-{key}.ttf")
    fb.save(out)
    return out, len(order)

if __name__ == '__main__':
    keys = sys.argv[1:] or list(STYLES)
    for k in keys:
        out, n = build(k)
        print(f"{os.path.basename(out)}: {n} glyphs")
