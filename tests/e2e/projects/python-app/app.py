import os

from flask import Flask

app = Flask(__name__)


@app.get("/")
def index():
    return {"python": True, "greeting": os.environ.get("GREETING")}
