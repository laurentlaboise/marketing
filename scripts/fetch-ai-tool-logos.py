#!/usr/bin/env python3
"""Download sharp logos for the AI tools catalog.

Prefers an official icon of at least 128px. Falls back to a Simple Icons SVG
when the vendor site only publishes a tiny favicon.
"""
from __future__ import annotations

import json
import os
import re
import ssl
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SEED = ROOT / "wts-admin/database/seed/top-100-ai-tools.json"
OUT = ROOT / "images/ai-tools"
MANIFEST = ROOT / "images/ai-tools/manifest.json"
SIMPLE_CACHE = Path("/tmp/simple-icons.json")
UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
MIN_SHARP = 128
CTX = ssl.create_default_context()

# Product pages that should use a parent or product brand mark.
BRAND_OVERRIDES = {
    "github-copilot": "GitHub Copilot",
    "chatgpt": "OpenAI",
    "openai-platform": "OpenAI",
    "dall-e": "OpenAI",
    "claude": "Claude",
    "anthropic-api": "Anthropic",
    "gemini": "Google Gemini",
    "google-analytics": "Google Analytics",
    "notebooklm": "Google",
    "microsoft-copilot": "Microsoft",
    "adobe-firefly": "Adobe",
    "adobe-podcast": "Adobe",
    "canva-magic-studio": "Canva",
    "figma-ai": "Figma",
    "magician-for-figma": "Figma",
    "notion-ai": "Notion",
    "hubspot-ai": "HubSpot",
    "framer-ai": "Framer",
    "meta-ai": "Meta",
    "amazon-q": "Amazon",
    "firebase": "Firebase",
    "grammarly": "Grammarly",
    "make": "Make",
    "n8n": "n8n",
    "zapier": "Zapier",
    "hugging-face": "Hugging Face",
    "huggingchat": "Hugging Face",
    "vercel": "Vercel",
    "v0-by-vercel": "Vercel",
    "v0": "Vercel",
}

# Official high-resolution marks when the homepage icon is tiny.
OFFICIAL_OVERRIDES = {
    "github-copilot": "https://github.githubassets.com/favicons/favicon-copilot.svg",
}


def si_slug(title: str) -> str:
    s = title.lower().replace("+", "plus").replace(".", "dot").replace("&", "and")
    return re.sub(r"[^a-z0-9]", "", s)


def load_simple_icons() -> dict:
    if not SIMPLE_CACHE.exists() or SIMPLE_CACHE.stat().st_size < 1000:
        req = urllib.request.Request(
            "https://cdn.jsdelivr.net/npm/simple-icons@13.21.0/_data/simple-icons.json",
            headers={"User-Agent": UA},
        )
        with urllib.request.urlopen(req, timeout=30, context=CTX) as res:
            SIMPLE_CACHE.write_bytes(res.read())
    icons = json.loads(SIMPLE_CACHE.read_text())["icons"]
    by_title = {}
    by_slug = {}
    for icon in icons:
        title = icon["title"]
        slug = si_slug(title)
        by_title[title.lower()] = icon
        by_slug[slug] = icon
        aliases = icon.get("aliases") or {}
        for aka in aliases.get("aka") or []:
            by_title[str(aka).lower()] = icon
    return {"title": by_title, "slug": by_slug}


class IconParser(HTMLParser):
    def __init__(self, base: str):
        super().__init__()
        self.base = base
        self.hrefs: list[str] = []
        self.manifest: str | None = None

    def handle_starttag(self, tag, attrs):
        data = {k.lower(): v for k, v in attrs if k}
        if tag == "link":
            rel = (data.get("rel") or "").lower()
            href = data.get("href")
            if not href:
                return
            if "icon" in rel or "apple-touch-icon" in rel:
                self.hrefs.append(urllib.parse.urljoin(self.base, href))
            if "manifest" in rel:
                self.manifest = urllib.parse.urljoin(self.base, href)
        if tag == "meta" and (data.get("property") or data.get("name") or "").lower() in {
            "og:image",
            "twitter:image",
        }:
            # Keep only as a last official candidate; caller filters by shape.
            href = data.get("content")
            if href:
                self.hrefs.append(urllib.parse.urljoin(self.base, href))


def fetch(url: str, timeout: int = 18) -> tuple[bytes, str, str]:
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "*/*"})
    with urllib.request.urlopen(req, timeout=timeout, context=CTX) as res:
        return res.read(), res.headers.get("content-type", ""), res.geturl()


def image_info(path: Path) -> dict:
    kind = subprocess.run(["file", "-b", str(path)], capture_output=True, text=True).stdout.strip()
    info = {"kind": kind, "width": 0, "height": 0, "svg": "SVG" in kind}
    if info["svg"]:
        info["width"] = 512
        info["height"] = 512
        return info
    try:
        out = subprocess.check_output(
            ["sips", "-g", "pixelWidth", "-g", "pixelHeight", str(path)],
            text=True,
            stderr=subprocess.DEVNULL,
        )
        for line in out.splitlines():
            if "pixelWidth" in line:
                info["width"] = int(line.split(":")[-1].strip() or 0)
            if "pixelHeight" in line:
                info["height"] = int(line.split(":")[-1].strip() or 0)
    except Exception:
        pass
    return info


def looks_like_image(blob: bytes, content_type: str) -> bool:
    if not blob or len(blob) < 40:
        return False
    head = blob[:200].lstrip().lower()
    if head.startswith(b"<!doctype") or head.startswith(b"<html") or b"<html" in head[:80]:
        return False
    if "svg" in content_type or blob.lstrip().startswith(b"<svg") or b"<svg" in blob[:300]:
        return True
    return blob.startswith((b"\x89PNG", b"\xff\xd8\xff", b"GIF8", b"RIFF", b"\x00\x00\x01\x00", b"\x00\x00\x02\x00"))


def save_candidate(blob: bytes, dest: Path) -> Path | None:
    dest.write_bytes(blob)
    info = image_info(dest)
    if info["svg"] or (info["width"] >= 16 and info["height"] >= 16):
        return dest
    dest.unlink(missing_ok=True)
    return None


def candidate_urls(website: str) -> list[str]:
    parsed = urllib.parse.urlparse(website)
    origin = f"{parsed.scheme}://{parsed.netloc}"
    urls = [
        urllib.parse.urljoin(origin + "/", "apple-touch-icon.png"),
        urllib.parse.urljoin(origin + "/", "apple-touch-icon-precomposed.png"),
        urllib.parse.urljoin(origin + "/", "favicon-192x192.png"),
        urllib.parse.urljoin(origin + "/", "favicon-512x512.png"),
        urllib.parse.urljoin(origin + "/", "android-chrome-192x192.png"),
        urllib.parse.urljoin(origin + "/", "android-chrome-512x512.png"),
    ]
    try:
        html, ctype, final = fetch(website)
        if b"<html" in html[:500].lower() or "html" in ctype:
            parser = IconParser(final)
            parser.feed(html.decode("utf-8", "ignore"))
            urls = parser.hrefs + urls
            if parser.manifest:
                try:
                    raw, _, _ = fetch(parser.manifest)
                    manifest = json.loads(raw.decode("utf-8", "ignore"))
                    for icon in manifest.get("icons") or []:
                        src = icon.get("src")
                        if src:
                            urls.append(urllib.parse.urljoin(parser.manifest, src))
                except Exception:
                    pass
    except Exception:
        pass
    # de-dupe, keep order
    seen = set()
    ordered = []
    for url in urls:
        if url not in seen and url.startswith("http"):
            seen.add(url)
            ordered.append(url)
    return ordered


def best_official(slug: str, website: str, work: Path) -> dict | None:
    urls = []
    if slug in OFFICIAL_OVERRIDES:
        urls.append(OFFICIAL_OVERRIDES[slug])
    urls.extend(candidate_urls(website))
    best = None
    for i, url in enumerate(urls[:18]):
        try:
            blob, ctype, final = fetch(url)
        except Exception:
            continue
        if not looks_like_image(blob, ctype):
            continue
        tmp = work / f"{slug}-cand-{i}"
        if not save_candidate(blob, tmp):
            continue
        info = image_info(tmp)
        # Skip wide social banners.
        if info["width"] and info["height"]:
            ratio = max(info["width"], info["height"]) / max(1, min(info["width"], info["height"]))
            if ratio > 1.35 and not info["svg"]:
                tmp.unlink(missing_ok=True)
                continue
        score = min(info["width"], info["height"])
        if info["svg"]:
            score = 1024
        record = {"path": tmp, "url": final, "score": score, "info": info, "source": "official"}
        if best is None or record["score"] > best["score"]:
            if best:
                best["path"].unlink(missing_ok=True)
            best = record
        else:
            tmp.unlink(missing_ok=True)
        if best and best["score"] >= 180:
            break
    return best


def simple_icon_for(tool: dict, catalog: dict) -> dict | None:
    names = []
    if tool["slug"] in BRAND_OVERRIDES:
        names.append(BRAND_OVERRIDES[tool["slug"]])
    names.append(tool["name"])
    # Drop common product suffixes.
    cleaned = re.sub(r"\b(ai|agent|studio|platform|chat|cli)\b", " ", tool["name"], flags=re.I)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    if cleaned:
        names.append(cleaned)
    host = urllib.parse.urlparse(tool.get("website_url") or "").netloc.lower()
    host = host[4:] if host.startswith("www.") else host
    label = host.split(".")[0] if host else ""
    if label:
        names.append(label)
    for name in names:
        icon = catalog["title"].get(name.lower()) or catalog["slug"].get(si_slug(name))
        if icon:
            return icon
    return None


def download_simple(icon: dict, dest: Path) -> bool:
    slug = si_slug(icon["title"])
    url = f"https://cdn.simpleicons.org/{slug}"
    try:
        blob, ctype, _ = fetch(url)
    except Exception:
        return False
    if not looks_like_image(blob, ctype):
        return False
    dest.write_bytes(blob)
    return True


def process_tool(tool: dict, catalog: dict) -> dict:
    slug = tool["slug"]
    work = Path("/tmp/ai-tool-logo-work")
    work.mkdir(parents=True, exist_ok=True)
    official = None
    try:
        official = best_official(slug, tool.get("website_url") or "", work)
    except Exception as exc:
        official = None
        official_error = str(exc)
    else:
        official_error = None

    chosen = None
    if official and official["score"] >= MIN_SHARP:
        chosen = official
    else:
        icon = simple_icon_for(tool, catalog)
        if icon:
            svg_path = work / f"{slug}.svg"
            if download_simple(icon, svg_path):
                chosen = {
                    "path": svg_path,
                    "url": f"https://cdn.simpleicons.org/{si_slug(icon['title'])}",
                    "score": 1024,
                    "info": {"svg": True, "width": 512, "height": 512, "kind": "SVG"},
                    "source": f"simple-icons:{icon['title']}",
                }
        if chosen is None and official and official["score"] >= 64:
            chosen = official
        if chosen is None:
            host = urllib.parse.urlparse(tool.get("website_url") or "").netloc
            if host:
                try:
                    blob, ctype, final = fetch(f"https://icon.horse/icon/{host}")
                    tmp = work / f"{slug}-horse"
                    if looks_like_image(blob, ctype) and save_candidate(blob, tmp):
                        info = image_info(tmp)
                        score = min(info["width"], info["height"])
                        if score >= 64:
                            chosen = {
                                "path": tmp,
                                "url": final,
                                "score": score,
                                "info": info,
                                "source": "icon.horse",
                            }
                except Exception:
                    pass

    if not chosen:
        return {
            "slug": slug,
            "name": tool["name"],
            "ok": False,
            "error": official_error or "no sharp logo",
            "official_score": official["score"] if official else 0,
        }

    info = chosen["info"]
    ext = ".svg" if info.get("svg") else ".png"
    dest = OUT / f"{slug}{ext}"
    src = chosen["path"]
    if ext == ".png" and not str(info.get("kind", "")).startswith("PNG"):
        subprocess.run(["sips", "-s", "format", "png", str(src), "--out", str(dest)], check=False, stdout=subprocess.DEVNULL)
    else:
        dest.write_bytes(src.read_bytes())
    final_info = image_info(dest)
    return {
        "slug": slug,
        "name": tool["name"],
        "ok": dest.exists() and dest.stat().st_size > 40,
        "file": f"/images/ai-tools/{dest.name}",
        "source": chosen["source"],
        "source_url": chosen["url"],
        "width": final_info["width"],
        "height": final_info["height"],
        "svg": final_info["svg"],
        "score": min(final_info["width"], final_info["height"]) if not final_info["svg"] else 1024,
    }


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    seed = json.loads(SEED.read_text())
    tools = seed["tools"] if isinstance(seed, dict) else seed
    catalog = load_simple_icons()
    results = []
    with ThreadPoolExecutor(max_workers=8) as pool:
        futures = {pool.submit(process_tool, tool, catalog): tool["slug"] for tool in tools}
        for fut in as_completed(futures):
            result = fut.result()
            results.append(result)
            status = "ok" if result.get("ok") else "FAIL"
            print(f"{status} {result['slug']} {result.get('source','')} {result.get('width','')}x{result.get('height','')}", flush=True)
    results.sort(key=lambda r: r["slug"])
    MANIFEST.write_text(json.dumps(results, indent=2))
    ok = sum(1 for r in results if r.get("ok"))
    sharp = sum(1 for r in results if r.get("ok") and (r.get("svg") or r.get("score", 0) >= MIN_SHARP))
    print(f"done {ok}/{len(results)} saved, {sharp} sharp")


if __name__ == "__main__":
    main()
