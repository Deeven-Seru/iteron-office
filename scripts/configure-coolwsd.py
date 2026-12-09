#!/usr/bin/env python3
"""Apply our production settings to a full coolwsd.xml.

Usage:
    configure-coolwsd.py --input /etc/coolwsd/coolwsd.xml \
        --output ./coolwsd.prod.xml \
        --server-name https://edit.iteron.deeven.me \
        --wopi-host https://app.iteron.deeven.me \
        --brand "Iteron Office" \
        --brand-url https://iteron.deeven.me

The input must be the full config installed by `make install` (or copied out of
the running container). We patch by element path, keep comments, and write a new
file; review the diff before deploying.
"""
from __future__ import annotations

import argparse
import sys
import xml.etree.ElementTree as ET


def parse(path: str) -> ET.ElementTree:
    # insert_comments keeps the (very useful) upstream comments in the output.
    parser = ET.XMLParser(target=ET.TreeBuilder(insert_comments=True))
    return ET.parse(path, parser=parser)


def require(root: ET.Element, path: str) -> ET.Element:
    node = root.find(path)
    if node is None:
        raise SystemExit(f"configure-coolwsd: missing element <{path}>")
    return node


def set_text(root: ET.Element, path: str, value: str) -> None:
    # Create the element (and parents) if the installed config does not have it.
    # `coolwsd.xml.in` only gains brandProductName/brandProductURL at configure
    # time, so this also lets us test against the template.
    node = root
    for part in path.split("/"):
        child = node.find(part)
        if child is None:
            child = ET.SubElement(node, part)
        node = child
    node.text = value


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", required=True)
    ap.add_argument("--output", required=True)
    ap.add_argument("--server-name", required=True,
                    help="external editor origin, e.g. https://edit.iteron.deeven.me")
    ap.add_argument("--wopi-host", required=True,
                    help="our WOPI host origin, e.g. https://app.iteron.deeven.me")
    ap.add_argument("--brand", required=True)
    ap.add_argument("--brand-url", required=True)
    ap.add_argument("--ssl", choices=["true", "false"], default="true")
    ap.add_argument("--allow-extra-wopi-host", action="append", default=[],
                    help="additional WOPI host/alias to trust (repeatable)")
    args = ap.parse_args()

    tree = parse(args.input)
    root = tree.getroot()

    # Public identity.
    set_text(root, "server_name", args.server_name)
    set_text(root, "user_interface/brandProductName", args.brand)
    set_text(root, "user_interface/brandProductURL", args.brand_url)

    # TLS is usually terminated by the reverse proxy; keep coolwsd on plain HTTP
    # inside the private network unless we terminate here.
    set_text(root, "ssl/enable", args.ssl)

    # Safe defaults for a multi-tenant service.
    set_text(root, "security/enable_macros_execution", "false")
    set_text(root, "security/enable_metrics_unauthenticated", "false")
    set_text(root, "admin_console/enable", "false")

    # Trust exactly our WOPI host(s). mode=groups disables the "first caller wins"
    # behaviour, which is unsafe on the public internet.
    alias_groups = require(root, "storage/wopi/alias_groups")
    alias_groups.set("mode", "groups")
    for child in list(alias_groups):
        if child.tag in ("group", "host", "alias"):
            alias_groups.remove(child)

    hosts = [args.wopi_host] + args.allow_extra_wopi_host
    for host in hosts:
        group = ET.SubElement(alias_groups, "group")
        node = ET.SubElement(group, "host", {"allow": "true"})
        node.text = host

    tree.write(args.output, encoding="utf-8", xml_declaration=True)
    print(f"configure-coolwsd: wrote {args.output}")
    print(f"  server_name      = {args.server_name}")
    print(f"  wopi hosts       = {', '.join(hosts)}")
    print(f"  brand            = {args.brand}")
    print(f"  ssl.enable       = {args.ssl}")
    print("  macros           = disabled")
    print("  admin console    = disabled")
    print("  metrics unauth   = disabled")
    return 0


if __name__ == "__main__":
    sys.exit(main())
