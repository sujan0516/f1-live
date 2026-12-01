import os

# Tests never start background network jobs or the live SignalR client.
os.environ.setdefault("F1_DISABLE_BACKGROUND", "1")
os.environ.setdefault("F1_ENABLE_LIVEF1", "0")
