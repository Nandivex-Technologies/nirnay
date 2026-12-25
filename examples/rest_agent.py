"""Calling Nirnay from Python (or any language) over HTTP.

Start the server first:   nirnay serve
Then run:                 python examples/rest_agent.py
"""

import json
import os
import urllib.request

URL = os.environ.get("NIRNAY_URL", "http://127.0.0.1:8787")


def decide(text, questions):
    headers = {"content-type": "application/json"}
    if os.environ.get("NIRNAY_TOKEN"):
        headers["authorization"] = f"Bearer {os.environ['NIRNAY_TOKEN']}"
    body = json.dumps({"input": text, "questions": questions}).encode("utf-8")
    request = urllib.request.Request(f"{URL}/v1/decide", data=body, headers=headers)
    with urllib.request.urlopen(request, timeout=90) as response:
        return json.load(response)["answers"]


if __name__ == "__main__":
    answers = decide(
        "Server is down and customers cannot pay",
        {"urgent": {"type": "noul", "instructions": "Is this urgent?"}},
    )
    print("urgent:", round(answers["urgent"]["noul"], 2))
