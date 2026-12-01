"""Browser acceptance against deployed assets using synthetic subscriber responses."""

import subprocess
import sys
from pathlib import Path


def main():
    root = Path(__file__).resolve().parents[1]
    prod = sys.argv[1:] == ["--prod"]
    assert prod or not sys.argv[1:]
    origin = "https://sd.oss-ab.net" if prod else "https://172.17.7.2:9443"
    network = "oss-control-dev_backend" if prod else "oss-cabinet-dev_isolated"
    web = "oss-control-dev-web-1" if prod else "oss-cabinet-dev-cabinet_web-1"
    address = subprocess.check_output(
        [
            "docker",
            "inspect",
            web,
            "--format",
            '{{with index .NetworkSettings.Networks "' + network + '"}}{{.IPAddress}}{{end}}',
        ],
        text=True,
    ).strip()
    assert address
    command = [
        "docker",
        "run",
        "--rm",
        "--user",
        "1001:1001",
        "--network",
        network,
        "--add-host",
        "sd.oss-ab.net:" + address,
        "--shm-size=1g",
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges",
        "--tmpfs",
        "/tmp:rw,exec,uid=1001,gid=1001,size=1g",
        "-e",
        "HOME=/tmp/browser-home",
        "-e",
        "NODE_PATH=/opt/browser-runtime/node_modules",
        "-e",
        "OSS_BROWSER_ORIGIN=" + origin,
        "-v",
        "/tmp/oss-notification-browser-runtime:/opt/browser-runtime:ro",
        "-v",
        f"{root}/dev/browser_subscriber_state.cjs:/run/browser.cjs:ro",
    ]
    if not prod:
        command += [
            "-v",
            f"{root}/.dev-secrets/users.json:/run/dev-users.json:ro",
            "-v",
            f"{root}/.dev-secrets/certs/ca.crt:/run/dev-ca.crt:ro",
        ]
    setup = (
        'mkdir -p "$HOME/.pki/nssdb" && certutil -N -d "sql:$HOME/.pki/nssdb" --empty-password && '
    )
    if not prod:
        setup += 'certutil -A -d "sql:$HOME/.pki/nssdb" -n oss-dev -t "C,," -i /run/dev-ca.crt && '
    command += ["oss-control-dev-browser:local", "sh", "-c", setup + "node /run/browser.cjs"]
    subprocess.run(command, check=True)


if __name__ == "__main__":
    main()
