from f1_app.standings import get_dynamic_bootstrap
import json
with open('data/bootstrap_data.json') as f:
    boot = json.load(f)
res = get_dynamic_bootstrap(boot)
for r in res.get('RACE_SCHEDULE', []):
    if r.get('next'):
        print("NEXT:", r.get('n'), r.get('f'))
    if not r.get('done') and not r.get('canc') and not r.get('next'):
        print("AFTER NEXT:", r.get('n'), r.get('f'))
