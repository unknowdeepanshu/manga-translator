"""Offline stand-in for PaddleOCR text *detection* (no network / no paddle here).
Finds ink glyph blobs and groups them into line/column polygons, like a DB detector would."""
import cv2, numpy as np

def propose_text_regions(img):
    g = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    h, w = g.shape
    s = max(1.0, min(h, w) / 700.0)
    ink = cv2.adaptiveThreshold(g, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, 21, 12)
    n, lab, st, _ = cv2.connectedComponentsWithStats(ink, connectivity=8)
    glyph = np.zeros_like(ink)
    for i in range(1, n):
        x, y, bw, bh, a = st[i]
        if not (6*s <= max(bw, bh) <= 70*s): continue
        if min(bw, bh) < 2*s: continue
        if a / (bw*bh) > 0.9 and min(bw,bh) < 3*s: continue
        glyph[lab == i] = 255
    regs = []
    # group vertically (columns) and horizontally (rows)
    for kern in [(int(5*s), int(22*s)), (int(22*s), int(5*s))]:
        m = cv2.dilate(glyph, cv2.getStructuringElement(cv2.MORPH_RECT, kern))
        cs, _ = cv2.findContours(m, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        for c in cs:
            x, y, bw, bh = cv2.boundingRect(c)
            roi = glyph[y:y+bh, x:x+bw]
            cnt = cv2.countNonZero(roi)
            if cnt < 40*s*s: continue
            if bw*bh > 0.05*h*w: continue
            if max(bw, bh) < 12*s: continue
            dens = cnt / float(bw*bh)
            if dens < 0.12 or dens > 0.7: continue
            regs.append([x, y, bw, bh])
    # nms by IoU / containment
    regs.sort(key=lambda r: -(r[2]*r[3]))
    keep = []
    for r in regs:
        ok = True
        for k in keep:
            ix = max(0, min(r[0]+r[2], k[0]+k[2]) - max(r[0], k[0]))
            iy = max(0, min(r[1]+r[3], k[1]+k[3]) - max(r[1], k[1]))
            if ix*iy / float(r[2]*r[3]) > 0.5: ok = False; break
        if ok: keep.append(r)
    out = []
    for i, (x, y, bw, bh) in enumerate(sorted(keep, key=lambda r: (r[1], r[0]))):
        out.append({"region_id": f"p{i:03d}", "bbox": [x, y, bw, bh],
                    "polygon": [[x, y], [x+bw, y], [x+bw, y+bh], [x, y+bh]], "text": "", "confidence": 0.9})
    return out
