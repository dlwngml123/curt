"""Install the CURT dashboard as a per-user macOS background service."""

import os
import plistlib
import shutil
import socket
import sqlite3
import subprocess
import sys
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory

LABEL = 'com.curt.trend-monitor'
PORT = 8765
SOURCE = Path(__file__).resolve().parent


def prepare_runtime(source, runtime):
    data = runtime / 'var'
    data.mkdir(parents=True, mode=0o700, exist_ok=True)
    for name in ('app.py', 'monitor.py', 'demo.py'):
        shutil.copyfile(source / name, runtime / name)
    shutil.copytree(source / 'static', runtime / 'static', dirs_exist_ok=True)

    with TemporaryDirectory(dir=data) as folder:
        staging = Path(folder)
        for name in ('youtube-api-key', 'admin-password.json'):
            original = source / 'var' / name
            destination = data / name
            if original.is_file() and not destination.exists():
                copy = staging / name
                shutil.copyfile(original, copy)
                copy.chmod(0o600)
                copy.replace(destination)

        original_db = source / 'var' / 'trend.sqlite3'
        destination_db = data / 'trend.sqlite3'
        if original_db.is_file() and not destination_db.exists():
            backup = staging / destination_db.name
            with closing(sqlite3.connect(original_db.as_uri() + '?mode=ro', uri=True)) as old:
                with closing(sqlite3.connect(backup)) as new:
                    old.backup(new)
            backup.chmod(0o600)
            backup.replace(destination_db)


def agent_config(runtime):
    return {
        'Label': LABEL,
        'ProgramArguments': [sys.executable, '-u', str(runtime / 'app.py'), '--host', '127.0.0.1', '--port', str(PORT)],
        'WorkingDirectory': str(runtime),
        'EnvironmentVariables': {'TREND_MODE': 'live'},
        'RunAtLoad': True,
        'KeepAlive': True,
        'ThrottleInterval': 15,
        'StandardOutPath': str(runtime / 'var' / 'launchagent.out.log'),
        'StandardErrorPath': str(runtime / 'var' / 'launchagent.err.log'),
    }


def main():
    if sys.platform != 'darwin':
        raise SystemExit('이 설치 도구는 macOS용입니다.')
    os.umask(0o077)
    domain = f'gui/{os.getuid()}'
    loaded = subprocess.run(['/bin/launchctl', 'print', f'{domain}/{LABEL}'], capture_output=True).returncode == 0
    if loaded:
        raise SystemExit('CURT 서비스가 이미 등록돼 있습니다. 업데이트하려면 운영 문서의 중지 절차를 먼저 실행하세요.')
    with socket.socket() as check:
        check.settimeout(1)
        if check.connect_ex(('127.0.0.1', PORT)) == 0:
            raise SystemExit('8765 포트가 사용 중입니다. 기존 CURT 서버를 종료한 뒤 다시 실행하세요.')

    library = Path.home() / 'Library'
    runtime = library / 'Application Support' / 'CURT Trend Monitor'
    agents = library / 'LaunchAgents'
    agents.mkdir(mode=0o700, exist_ok=True)
    prepare_runtime(SOURCE, runtime)

    target = agents / (LABEL + '.plist')
    with TemporaryDirectory(dir=agents) as folder:
        config = Path(folder) / target.name
        config.write_bytes(plistlib.dumps(agent_config(runtime)))
        subprocess.run(['/usr/bin/plutil', '-lint', str(config)], check=True)
        config.replace(target)
    subprocess.run(['/bin/launchctl', 'bootstrap', domain, str(target)], check=True)
    print(f'CURT를 macOS 백그라운드 서비스로 등록했습니다. http://127.0.0.1:{PORT}/')


if __name__ == '__main__':
    main()
