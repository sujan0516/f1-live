import urllib.request, json, ssl
ctx = ssl.create_default_context()
ctx.check_hostname = False
ctx.verify_mode = ssl.CERT_NONE
req = urllib.request.Request("https://api.openf1.org/v1/sessions?year=2026", headers={"User-Agent": "F1Dashboard/1.0"})
try:
    with urllib.request.urlopen(req, context=ctx) as r:
        data = json.loads(r.read().decode())
        print("2026 sessions:", len(data))
        if data:
            print(data[-1])
except Exception as e:
    print(e)
