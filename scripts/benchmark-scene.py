"""Run from the MiniCAD checkout with its Python. See docs/scene-worker.md."""

import argparse
import base64
import hashlib
import json
import subprocess
import sys
import tempfile
from pathlib import Path
from statistics import median
from time import perf_counter as clock

# Keep instrumentation outside MiniCAD. Include interpreter startup in init.
PROBE = """
import sys, time, json
from app.cli import main, three_d
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox
metrics = {'init':time.perf_counter()-float(sys.argv[1])}
def wrap(name, fn):
    def run(*a, **kw):
        start=time.perf_counter()
        result=fn(*a, **kw)
        metrics[name]=time.perf_counter()-start
        return result
    return run
three_d._load=wrap('recipe',three_d._load)
three_d._export=wrap('export',three_d._export)
code=main(sys.argv[3:])
with open(sys.argv[2],'w') as stream: json.dump(metrics,stream)
sys.exit(code)
"""


def baseline(model, directory):
    totals = dict(init=0, recipe=0, export=0, calls=0)
    timings = directory / "times.json"

    def call(*args):
        data = subprocess.check_output(
            [sys.executable, "-c", PROBE, str(clock()), str(timings), "3d", *args, "--json", "--", str(model)]
        )
        totals["calls"] += 1
        for key, value in json.loads(timings.read_text()).items():
            totals[key] += value
        return json.loads(data)

    start = clock()
    report = call("stats")
    meshes = {}
    for i, body in enumerate(report["objects"]):
        if body.get("visible", True):
            output = directory / f"{i}.stl"
            call(
                "apply",
                "--object",
                body["name"],
                "-o",
                str(output),
                *(["--section"] if body.get("section") else []),
            )
            meshes[body["name"]] = hashlib.sha256(output.read_bytes()).hexdigest()
    totals["total"] = clock() - start
    return dict(model=model.name, **totals, meshes=meshes, report=report)


def persistent(models, repeats):
    started = clock()
    with subprocess.Popen(
        [sys.executable, "cad_cli.py", "3d", "worker"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
    ) as worker:
        try:
            if json.loads(worker.stdout.readline()) != {"ready": 1}:
                raise RuntimeError("Missing worker handshake")
            init = clock() - started
            request_id = 0
            for model in models:
                for sample in range(repeats):
                    request_id += 1
                    started = clock()
                    query = {"method": "preview", "scene": str(model), "id": request_id}
                    worker.stdin.write(json.dumps(query).encode() + b"\n")
                    worker.stdin.flush()
                    reply = json.loads(worker.stdout.readline())
                    elapsed = clock() - started
                    if reply.get("id") != request_id or "error" in reply:
                        raise RuntimeError(str(reply.get("error", "Unexpected reply")))
                    value = reply["result"]
                    meshes = {
                        name: hashlib.sha256(base64.b64decode(stl, validate=True)).hexdigest()
                        for name, stl in zip(value["meshNames"], value["meshes"], strict=True)
                    }
                    yield dict(
                        model=model.name,
                        sample=sample,
                        calls=1,
                        init=init if request_id == 1 else 0,
                        total=elapsed,
                        meshes=meshes,
                        report=value["report"],
                        **value["timings"],
                    )
        finally:
            worker.stdin.close()
            try:
                worker.wait(timeout=10)
            except subprocess.TimeoutExpired:
                worker.kill()
                worker.wait()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("models", nargs="+", type=Path)
    parser.add_argument("--baseline", type=Path, help="Record the original per-body CLI path here")
    parser.add_argument("--compare", type=Path, help="Verify worker results against a baseline")
    parser.add_argument("--repeats", type=int, default=5)
    options = parser.parse_args()
    models = [path.resolve() for path in options.models]
    if options.baseline:
        with options.baseline.open("x", encoding="utf-8") as output:
            for model in models:
                with tempfile.TemporaryDirectory() as temp:
                    result = baseline(model, Path(temp))
                print(json.dumps(result), file=output, flush=True)
                print(model.name, {k: v for k, v in result.items() if k not in ("report", "meshes")})
        return
    if options.repeats < 2:
        parser.error("Use at least two samples")
    expected = {}
    if options.compare:
        for line in options.compare.read_text(encoding="utf-8").splitlines():
            previous = json.loads(line)
            expected[previous["model"]] = previous
    samples = {}
    for value in persistent(models, options.repeats):
        name = value["model"]
        if options.compare:
            for key in ("report", "meshes"):
                if value[key] != expected[name][key]:
                    raise RuntimeError(f"{name}: {key} differs from CLI")
        if value["sample"] == 0:
            print(name, "first", {k: v for k, v in value.items() if k not in ("report", "meshes")})
        else:
            samples.setdefault(name, []).append(value)
    for name, rows in samples.items():
        print(
            name,
            "warm medians (s)",
            {k: median(row[k] for row in rows) for k in ("recipe", "stats", "export", "total")},
        )


if __name__ == "__main__":
    main()
