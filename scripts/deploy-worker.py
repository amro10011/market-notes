#!/usr/bin/env python3
"""Deploy worker.js to Cloudflare Workers as `amz-fetch-test`.

Reuses the authenticated call() helper from the custom.cloudflare connector
(~/workspace/custom-connectors/custom.cloudflare/bin/cf.py) — the API token
never appears in this file, in arguments, or in logs.

Usage:
  python3 scripts/deploy-worker.py [--worker NAME] [--file worker.js]

Free tier only; no new account is created here.
"""
import importlib.util
import json
import sys
import uuid
from pathlib import Path

CF_PY = "/home/hatch/workspace/custom-connectors/custom.cloudflare/bin/cf.py"
WORKER_SUBDOMAIN = "roqia78323"


def load_cf():
    spec = importlib.util.spec_from_file_location("cf", CF_PY)
    cf = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(cf)
    return cf


def main():
    args = sys.argv[1:]
    worker_name = "amz-fetch-test"
    worker_file = Path(__file__).resolve().parent.parent / "worker.js"
    i = 0
    while i < len(args):
        if args[i] == "--worker" and i + 1 < len(args):
            worker_name = args[i + 1]
            i += 2
        elif args[i] == "--file" and i + 1 < len(args):
            worker_file = Path(args[i + 1])
            i += 2
        else:
            print(f"unknown arg: {args[i]}")
            return 1

    script = worker_file.read_bytes()
    cf = load_cf()
    account_id = cf.get_account_id()
    if not account_id:
        print("ERROR: no Cloudflare account id")
        return 1

    metadata = {
        "main_module": "worker.js",
        "compatibility_date": "2024-01-01",
        "workers_dev": True,
        "bindings": [],
    }
    boundary = "----cf-" + uuid.uuid4().hex
    parts = []
    parts.append(
        f"--{boundary}\r\n"
        'Content-Disposition: form-data; name="metadata"\r\n'
        "Content-Type: application/json\r\n\r\n"
        + json.dumps(metadata)
        + "\r\n"
    )
    head = (
        f"--{boundary}\r\n"
        'Content-Disposition: form-data; name="worker.js"; filename="worker.js"\r\n'
        "Content-Type: application/javascript+module\r\n\r\n"
    ).encode()
    tail = f"\r\n--{boundary}--\r\n".encode()
    body = parts[0].encode() + head + script + tail

    status, data = cf.call(
        "PUT",
        f"/accounts/{account_id}/workers/scripts/{worker_name}",
        body=body,
        content_type=f"multipart/form-data; boundary={boundary}",
    )
    print(json.dumps({"upload": {"status": status, "success": data.get("success"),
                                 "errors": data.get("errors")}}))
    if not data.get("success"):
        return 1

    # A fresh script's workers.dev route is disabled by default; enable it.
    status, data = cf.call(
        "POST",
        f"/accounts/{account_id}/workers/scripts/{worker_name}/subdomain",
        {"enabled": True},
    )
    print(json.dumps({"subdomain": {"status": status,
                                    "enabled": (data.get("result") or {}).get("enabled")}}))
    print(json.dumps({"worker_url": f"https://{worker_name}.{WORKER_SUBDOMAIN}.workers.dev"}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
