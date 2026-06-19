import urllib.request
import json
import ssl
ctx = ssl.create_default_context()
ctx.check_hostname = False
ctx.verify_mode = ssl.CERT_NONE
req = urllib.request.Request("https://api.openf1.org/v1/sessions?year=2025", headers={"User-Agent": "F1Dashboard/1.0"})
try:
    with urllib.request.urlopen(req, context=ctx) as r:
        data = json.loads(r.read().decode())
        print("2025 sessions:", len(data))
except Exception as e:
    print(e)

req = urllib.request.Request("https://api.openf1.org/v1/sessions?year=2024", headers={"User-Agent": "F1Dashboard/1.0"})
try:
    with urllib.request.urlopen(req, context=ctx) as r:
        data = json.loads(r.read().decode())
        races = [d for d in data if d.get('session_type') == 'Race']
        print("2024 races:", len(races))
        if races:
            print("Last 2024 race:", races[-1].get('meeting_name'))
except Exception as e:
    print(e)
