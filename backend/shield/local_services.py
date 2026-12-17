"""Run private, persistent development services on loopback. No cloud credentials."""

import argparse
import json
import os
import secrets
import shutil
import socket
import subprocess
import time
from contextlib import ExitStack, contextmanager
from pathlib import Path
from urllib.error import URLError
from urllib.request import urlopen

import redis

HOST = "127.0.0.1"
BUCKET = "shield-evidence"


def binary(name):
    path = shutil.which(name)
    if not path:
        raise RuntimeError(f"Add {name} to PATH before starting local services.")
    return path


def private_file(path, contents):
    path.touch(mode=0o600, exist_ok=False)
    path.write_text(contents, encoding="utf-8")


@contextmanager
def process(directory, name, command, env):
    """Only stop children started by this invocation, including on test failures."""
    with (directory / f"{name}.log").open("ab") as output:
        child = subprocess.Popen(
            command,
            cwd=directory,
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=output,
            stderr=subprocess.STDOUT,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        try:
            yield child
        finally:
            if child.poll() is None:
                child.terminate()
                try:
                    child.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait(timeout=10)


def check_running(children, directory):
    for name, child in children.items():
        if child.poll() is not None:
            raise RuntimeError(f"{name} stopped. Check {directory / (name + '.log')}")


def wait_ready(children, directory, endpoint, broker):
    end = time.monotonic() + 45
    with redis.Redis.from_url(broker, socket_connect_timeout=1, socket_timeout=2) as r:
        while time.monotonic() < end:
            check_running(children, directory)
            try:
                with urlopen(endpoint + "/minio/health/ready", timeout=2) as response:
                    if response.status == 200 and r.ping():
                        check_running(children, directory)
                        return
            except (URLError, OSError, redis.ConnectionError, redis.TimeoutError):
                time.sleep(0.25)
    raise RuntimeError(f"MinIO or Redis did not start. Check logs in {directory}")


def provision(directory, root, endpoint):
    """Use mc once. The API only receives a key scoped to the evidence prefix."""
    credentials = directory / "app-key.json"
    if not credentials.exists():
        env = {
            **os.environ,
            "MC_HOST_shield": f"http://{root['user']}:{root['secret']}@{endpoint.removeprefix('http://')}",
            "MC_CONFIG_DIR": str(directory / "mc"),
            "MC_NO_COLOR": "1",
        }

        def mc(*args):
            result = subprocess.run(
                [binary("mc"), "--json", *args],
                check=False,
                env=env,
                capture_output=True,
                timeout=40,
                text=True,
                encoding="utf-8",
            )
            if result.returncode:
                raise RuntimeError(
                    f"MinIO client failed during {args[0]}. Check local service configuration."
                )
            return result.stdout

        mc("mb", "--ignore-existing", "shield/" + BUCKET)
        policy = directory / "evidence-policy.json"
        policy.write_text(
            json.dumps(
                {
                    "Version": "2012-10-17",
                    "Statement": [
                        {
                            "Effect": "Allow",
                            "Action": [
                                "s3:GetObject",
                                "s3:PutObject",
                                "s3:DeleteObject",
                            ],
                            "Resource": [f"arn:aws:s3:::{BUCKET}/evidence/*"],
                        }
                    ],
                }
            ),
            encoding="utf-8",
        )
        key = json.loads(
            mc("admin", "accesskey", "create", "--policy", str(policy), "shield")
        )
        private_file(
            credentials,
            json.dumps(
                {
                    "S3_ACCESS_KEY": key["accessKey"],
                    "S3_SECRET_KEY": key["secretKey"],
                }
            ),
        )
    return json.loads(credentials.read_text(encoding="utf-8"))


@contextmanager
def services(directory, minio_port=9000, redis_port=6379):
    # Never send this workspace's credentials to an existing listener.
    if minio_port == redis_port:
        raise ValueError("MinIO and Redis require distinct ports.")
    for port in (minio_port, redis_port):
        if not 1 <= port <= 65535:
            raise ValueError("Choose a port between 1 and 65535.")
        with socket.socket() as probe:
            probe.settimeout(1)
            if probe.connect_ex((HOST, port)) == 0:
                raise RuntimeError(f"Port {port} is in use. Choose another local port.")
    directory = directory.resolve()
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    vault = directory / "local.json"
    if not vault.exists():
        private_file(
            vault,
            json.dumps(
                {
                    "user": secrets.token_hex(10),
                    "secret": secrets.token_hex(24),
                    "redis": secrets.token_hex(32),
                }
            ),
        )
    root = json.loads(vault.read_text(encoding="utf-8"))
    endpoint = f"http://{HOST}:{minio_port}"
    broker = f"redis://:{root['redis']}@{HOST}:{redis_port}/0"
    config = directory / "redis.conf"
    if not config.exists():
        private_file(
            config,
            f"bind {HOST}\nprotected-mode yes\nrequirepass {root['redis']}\nappendonly yes\n",
        )
    minio_env = {
        **os.environ,
        "MINIO_ROOT_USER": root["user"],
        "MINIO_ROOT_PASSWORD": root["secret"],
        "MINIO_BROWSER": "off",
        "MINIO_UPDATE": "off",
    }
    with ExitStack() as stack:
        children = {
            "redis": stack.enter_context(
                process(
                    directory,
                    "redis",
                    [binary("redis-server"), "redis.conf", "--port", str(redis_port)],
                    os.environ,
                )
            ),
            "minio": stack.enter_context(
                process(
                    directory,
                    "minio",
                    [
                        binary("minio"),
                        "server",
                        "--address",
                        f"{HOST}:{minio_port}",
                        "--console-address",
                        f"{HOST}:0",
                        str(directory / "objects"),
                    ],
                    minio_env,
                )
            ),
        }
        wait_ready(children, directory, endpoint, broker)
        yield (
            {
                "S3_ENDPOINT_URL": endpoint,
                "S3_REGION": "us-east-1",
                "S3_BUCKET": BUCKET,
                **provision(directory, root, endpoint),
                "CELERY_BROKER_URL": broker,
            },
            children,
        )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--state-dir", type=Path, default=Path.home() / ".shield-local")
    parser.add_argument("--minio-port", type=int, default=9000)
    parser.add_argument("--redis-port", type=int, default=6379)
    args = parser.parse_args()
    with services(args.state_dir, args.minio_port, args.redis_port) as (env, children):
        path = args.state_dir / "connection.env"
        contents = "".join(f"{name}={value}\n" for name, value in env.items())
        if not path.exists():
            private_file(path, contents)
        elif path.read_text(encoding="utf-8") != contents:
            path.write_text(contents, encoding="utf-8")
        print(
            f"MinIO and Redis ready on {HOST}. Private settings in {path}.", flush=True
        )
        while True:
            check_running(children, args.state_dir)
            time.sleep(2)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
