import sys
from datetime import datetime, timezone
from f1_app.openf1_public import find_latest_session_of_type

sess, is_live = find_latest_session_of_type("Race", year=2025)
if sess:
    print("2025 Latest:", sess.get("meeting_name"), sess.get("date_start"))
else:
    print("2025 None")

sess, is_live = find_latest_session_of_type("Race", year=2024)
if sess:
    print("2024 Latest:", sess.get("meeting_name"), sess.get("date_start"))
else:
    print("2024 None")

