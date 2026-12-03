"""
Jadwal - Step 1: extract Islamabad's drivable road network from OpenStreetMap.

Uses OSMnx (download) + NetworkX (largest strongly-connected component) and
writes a compact JSON graph that the web app loads: data/islamabad_graph.json

Usage (run once, needs internet):
    pip install osmnx
    python scripts/extract_graph.py

Options:
    --bbox S W N E     bounding box (default covers Islamabad + Bahria Town + DHA)
    --out PATH         output file (default data/islamabad_graph.json)
    --no-residential   drop residential streets for a smaller/faster graph
"""
import argparse
import json
import math
import os
import sys

import networkx as nx

# South, West, North, East  - Islamabad sectors, Bani Gala, Bahria Town, DHA, PWD
DEFAULT_BBOX = (33.47, 72.93, 33.76, 73.22)

# Road classes -> compact codes used by the web app (must match js/graph.js)
CLASS_CODES = {
    "motorway": 0, "trunk": 1, "primary": 2, "secondary": 3, "tertiary": 4,
    "unclassified": 5, "residential": 6,
    "motorway_link": 7, "trunk_link": 7, "primary_link": 7,
    "secondary_link": 7, "tertiary_link": 7,
}
# Fallback speeds (km/h) when OSM has no maxspeed tag
DEFAULT_SPEED = {0: 100, 1: 80, 2: 60, 3: 50, 4: 40, 5: 30, 6: 25, 7: 40}

POI_TAGS = {
    "amenity": ["cafe", "restaurant", "fast_food", "ice_cream", "food_court", "cinema"],
    "leisure": ["park"],
    "shop": ["mall"],
}


def first(value):
    """OSMnx sometimes stores tags as lists when merged - take the first."""
    if isinstance(value, (list, tuple)):
        return value[0] if value else None
    return value


def parse_speed(raw, cls):
    raw = first(raw)
    if raw is not None:
        try:
            s = str(raw).lower().replace("km/h", "").replace("kmh", "").strip()
            if "mph" in s:
                return max(10, round(float(s.replace("mph", "").strip()) * 1.609))
            v = float(s)
            if 5 <= v <= 140:
                return round(v)
        except ValueError:
            pass
    return DEFAULT_SPEED[cls]


def largest_scc(G):
    """Keep only the largest strongly-connected component so every pin can reach every other."""
    comp = max(nx.strongly_connected_components(G), key=len)
    return G.subgraph(comp).copy()


def graph_to_json(G, bbox, pois=None, places=None):
    """Convert a directed (Multi)DiGraph with node attrs y/x and edge attrs
    length/highway/maxspeed/name into Jadwal's compact JSON structure."""
    node_ids = list(G.nodes)
    index = {n: i for i, n in enumerate(node_ids)}
    nodes = []
    for n in node_ids:
        d = G.nodes[n]
        nodes += [round(d["y"] * 1e6), round(d["x"] * 1e6)]

    names, name_index = [""], {"": 0}
    segs = []
    seen = {}
    for u, v, data in G.edges(data=True):
        if u == v:
            continue
        hw = first(data.get("highway")) or "unclassified"
        cls = CLASS_CODES.get(hw, 5)
        name = first(data.get("name")) or first(data.get("ref")) or ""
        name = str(name)
        if name not in name_index:
            name_index[name] = len(names)
            names.append(name)
        length = float(first(data.get("length")) or 0)
        if length <= 0:
            continue
        key = (min(index[u], index[v]), max(index[u], index[v]))
        if key in seen:
            # reverse direction already stored -> it is a two-way segment
            if segs[seen[key]] != index[u]:
                segs[seen[key] + 5] = 0
            continue
        seen[key] = len(segs)
        segs += [index[u], index[v], round(length * 10), cls,
                 parse_speed(data.get("maxspeed"), cls), 1, name_index[name]]

    return {
        "version": 1,
        "source": "OpenStreetMap contributors (ODbL) via OSMnx",
        "bbox": list(bbox),
        "nodes": nodes,
        "segs": segs,
        "names": names,
        "pois": pois or [],
        "places": places or [],
    }


def download(bbox, residential=True):
    import osmnx as ox

    s, w, n, e = bbox
    classes = ["motorway", "trunk", "primary", "secondary", "tertiary", "unclassified",
               "motorway_link", "trunk_link", "primary_link", "secondary_link", "tertiary_link"]
    if residential:
        classes.append("residential")
    road_filter = '["highway"~"^(' + "|".join(classes) + ')$"]'

    print(f"Downloading roads for bbox {bbox} (OSMnx {ox.__version__}) ...")
    major = int(ox.__version__.split(".")[0])
    if major >= 2:
        G = ox.graph_from_bbox((w, s, e, n), custom_filter=road_filter, simplify=False, retain_all=True)
    else:
        G = ox.graph_from_bbox(n, s, e, w, custom_filter=road_filter, simplify=False, retain_all=True)
    print(f"  raw graph: {G.number_of_nodes():,} nodes, {G.number_of_edges():,} edges")
    G = largest_scc(G)
    print(f"  largest strongly-connected component: {G.number_of_nodes():,} nodes")

    pois, places = [], []
    try:
        print("Downloading cafes, restaurants, parks and malls ...")
        if major >= 2:
            feats = ox.features_from_bbox((w, s, e, n), tags=POI_TAGS)
        else:
            feats = ox.features_from_bbox(n, s, e, w, tags=POI_TAGS)
        for _, row in feats.iterrows():
            name = row.get("name:en") if isinstance(row.get("name:en"), str) and row.get("name:en").strip() else row.get("name")
            if not isinstance(name, str) or not name.strip():
                continue
            kind = next((row.get(k) for k in ("amenity", "leisure", "shop")
                         if isinstance(row.get(k), str)), "place")
            c = row.geometry.centroid
            pois.append([round(c.y, 6), round(c.x, 6), kind, name.strip()])
        print(f"  {len(pois):,} named venues")
    except Exception as exc:  # venues are optional
        print("  (skipped venues:", exc, ")")

    try:
        print("Downloading sector / neighbourhood names for search ...")
        tags = {"place": ["suburb", "neighbourhood", "quarter", "village", "town", "city"]}
        if major >= 2:
            feats = ox.features_from_bbox((w, s, e, n), tags=tags)
        else:
            feats = ox.features_from_bbox(n, s, e, w, tags=tags)
        for _, row in feats.iterrows():
            name = row.get("name:en") if isinstance(row.get("name:en"), str) and row.get("name:en").strip() else row.get("name")
            if isinstance(name, str) and name.strip():
                c = row.geometry.centroid
                places.append([name.strip(), round(c.y, 6), round(c.x, 6)])
        print(f"  {len(places):,} place names")
    except Exception as exc:
        print("  (skipped places:", exc, ")")

    return G, pois, places


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--bbox", nargs=4, type=float, metavar=("S", "W", "N", "E"), default=DEFAULT_BBOX)
    p.add_argument("--out", default=os.path.join(os.path.dirname(__file__), "..", "data", "islamabad_graph.json"))
    p.add_argument("--no-residential", action="store_true")
    args = p.parse_args()

    try:
        G, pois, places = download(tuple(args.bbox), residential=not args.no_residential)
    except ImportError:
        sys.exit("OSMnx is not installed. Run:  pip install osmnx")

    data = graph_to_json(G, args.bbox, pois, places)
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(data, f, separators=(",", ":"), ensure_ascii=False)
    size = os.path.getsize(args.out) / 1e6
    print(f"\nSaved {args.out}  ({size:.1f} MB)")
    print(f"  {len(data['nodes']) // 2:,} intersections, {len(data['segs']) // 7:,} road segments")


if __name__ == "__main__":
    main()
