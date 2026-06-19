from f1_app.openf1_public import find_latest_session_of_type
sess, is_live = find_latest_session_of_type("Race", year=2025)
import json
print(json.dumps(sess, indent=2))
