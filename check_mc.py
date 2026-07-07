import urllib.request
import json
import time

def check():
    print("Requesting fresh monte-carlo prediction...")
    req = urllib.request.Request('http://127.0.0.1:8000/api/monte-carlo?fresh=1', method='POST')
    req.add_header('Content-Type', 'application/json')
    try:
        # Pass empty payload because the backend uses its own overlay if fresh=1
        with urllib.request.urlopen(req, data=b'{}', timeout=15) as response:
            data = json.loads(response.read().decode())
            
        print("\n--- CHAMPIONSHIP PROBABILITIES ---")
        probs = data.get('driverProbabilities', [])
        for i, d in enumerate(probs[:15]):
            print(f"{i+1}. {d.get('name')} - {d.get('probability')}% (Proj Pts: {d.get('projected_pts')})")
            
    except Exception as e:
        print("Error fetching prediction:", e)

if __name__ == '__main__':
    check()
