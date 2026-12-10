#!/usr/bin/env python3
"""Disposable localhost-only live-show load test. Never touches a deployed database.

Run from the repo: .venv-vote/bin/python scripts/vote/load_test.py --users 200
Needs the vote requirements plus httpx. Outputs application-payload and latency data.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import secrets
import socket
import statistics
import sys
import tempfile
import threading
import time
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

import httpx
import uvicorn

from services.vote.app import create_app
from services.vote.core import Config


def identifier():
    return str(uuid.uuid4())


def distribution(values):
    ordered = sorted(values)
    if not ordered:
        return {}
    return {"requests": len(ordered), "p50Ms": round(statistics.median(ordered), 2),
            "p95Ms": round(ordered[min(len(ordered)-1, int(len(ordered)*.95))], 2),
            "maxMs": round(ordered[-1], 2)}


async def exercise(base, count, duration):
    timeout = httpx.Timeout(30, read=45, pool=30)
    limits = httpx.Limits(max_connections=count*2+30, max_keepalive_connections=count+20)
    measurements = {"vote": [], "mentor": [], "progress": [], "join": []}
    async with httpx.AsyncClient(base_url=base, timeout=timeout, limits=limits, trust_env=False) as http, \
               httpx.AsyncClient(base_url=base, timeout=timeout, trust_env=False) as admin:
        response = await admin.post('/api/admin/session', json={"password": PASSWORD})
        response.raise_for_status()

        async def action(name, **values):
            state = (await admin.get('/api/admin/state')).json()
            result = await admin.post('/api/admin/action', json={"action": name, "requestId": identifier(), "expectedRevision": state['revision'], **values})
            assert result.status_code == 200, result.text
            return result.json()['state']

        async def request(method, path, *, token=None, metric=None, **kw):
            started = time.perf_counter()
            result = await http.request(method, path, headers={"Authorization": 'Bearer '+token} if token else {"Cookie": ""}, **kw)
            if metric:
                measurements[metric].append((time.perf_counter()-started)*1000)
            assert result.status_code == 200, result.text
            return result.json()

        semaphore = asyncio.Semaphore(40)

        async def audience(index):
            async with semaphore:
                session = await request('POST', '/api/session', json={})
                await request('PUT', '/api/profile', token=session['token'], json={"username": f"快乐的观众{index+1}"})
                return session

        users = await asyncio.gather(*(audience(i) for i in range(count)))
        state = await action('upsert_contestant', contestant={"name": "压测选手", "group": "本地测试"})
        contestant = state['contestants'][0]
        await action('select', contestantId=contestant['id'])
        state = await action('open', contestantId=contestant['id'])
        contestant = state['contestants'][0]

        ready = [asyncio.Event() for _ in users]
        controls = [0 for _ in users]
        payload_bytes = [0 for _ in users]
        stream_errors = []
        largest_peer_sample = 0
        lock_arrivals = []
        target_revision = None
        lock_started = 0

        async def stream(index, session):
            nonlocal largest_peer_sample
            try:
                async with http.stream('GET', '/api/events?show=default&entry=direct', headers={"Authorization": 'Bearer '+session['token']}) as response:
                    assert response.status_code == 200
                    kind = ''
                    async for line in response.aiter_lines():
                        payload_bytes[index] += len(line.encode('utf-8')) + 1
                        if line.startswith('event:'):
                            kind = line[6:].strip()
                        if line.startswith('data:'):
                            event = json.loads(line[5:])
                            if kind in {'snapshot', 'state'}:
                                controls[index] = event['revision']
                                ready[index].set()
                                if target_revision is not None and controls[index] == target_revision:
                                    lock_arrivals.append((time.perf_counter()-lock_started)*1000)
                            if kind == 'raffle':
                                largest_peer_sample = max(largest_peer_sample, len(event.get('peers', [])))
                                assert len(event.get('peers', [])) <= 12
                                assert 'selectedUserIds' not in event
            except asyncio.CancelledError:
                raise
            except Exception as error:
                stream_errors.append(str(error))

        streams = [asyncio.create_task(stream(i, session)) for i, session in enumerate(users)]
        try:
            await asyncio.wait_for(asyncio.gather(*(event.wait() for event in ready)), 30)
            stream_started = time.perf_counter()
            vote_payloads = [{"voted": True, "epoch": contestant['epoch'], "requestId": identifier()} for _ in users]
            await asyncio.gather(*(request('PUT', '/api/votes/'+contestant['id'], token=user['token'], metric='vote', json=vote_payloads[i]) for i, user in enumerate(users)))
            repeats = await asyncio.gather(*(request('PUT', '/api/votes/'+contestant['id'], token=users[i]['token'], json=vote_payloads[i]) for i in range(min(10,count))))
            assert all(item['replayed'] for item in repeats)
            before_lock = (await admin.get('/api/admin/state')).json()
            target_revision = before_lock['revision']+1
            lock_started = time.perf_counter()
            result = await admin.post('/api/admin/action', json={"action":"lock", "requestId":identifier(), "expectedRevision":before_lock['revision'], "contestantId":contestant['id']})
            assert result.status_code == 200
            deadline = time.monotonic()+15
            while min(controls) < target_revision and time.monotonic() < deadline:
                await asyncio.sleep(.02)
            assert min(controls) >= target_revision, 'Some SSE clients did not receive the lock'
            target_revision = None
            state = (await admin.get('/api/admin/state')).json()
            assert state['contestants'][0]['rawVotes'] == count

            state = await action('upsert_contestant', contestant={"name":"压测导师", "role":"mentor"})
            mentor = next(c for c in state['contestants'] if c['role']=='mentor')
            await action('select', contestantId=mentor['id'])
            state = await action('open', contestantId=mentor['id'])
            mentor = next(c for c in state['contestants'] if c['id']==mentor['id'])
            await asyncio.gather(*(request('PUT','/api/votes/'+mentor['id'],token=u['token'],metric='mentor',json={"voted":True,"epoch":mentor['epoch'],"requestId":identifier()}) for u in users))
            cancelled = await http.put('/api/votes/'+mentor['id'],headers={"Authorization":'Bearer '+users[0]['token']},json={"voted":False,"epoch":mentor['epoch'],"requestId":identifier()})
            assert cancelled.status_code == 409

            state = await action('raffle_prize', prize={"name":"压测纪念奖","description":"临时数据", "duration":duration,"winnerCount":3,
                "weights":[{"minProgress":0,"weight":1},{"minProgress":10,"weight":3},{"minProgress":30,"weight":8}]})
            state = await action('raffle_start', prizeId=state['live']['prizes'][0]['id'])
            round_id = state['live']['raffle']['id']
            await asyncio.gather(*(request('POST','/api/live/raffle/join',token=u['token'],metric='join',json={"roundId":round_id}) for u in users))
            await action('raffle_select', userIds=[users[0]['userId']])
            race_start = time.perf_counter()
            race_bytes_start = sum(payload_bytes)
            for sequence in range(1,6):
                batches = [{"roundId":round_id,"sequence":sequence,"progress":sequence*3} for _ in users]
                await asyncio.gather(*(request('PUT','/api/live/raffle/progress',token=u['token'],metric='progress',json=batches[i]) for i,u in enumerate(users)))
                replay = await request('PUT','/api/live/raffle/progress',token=users[0]['token'],json=batches[0])
                assert replay['me']['sequence'] == sequence
                await asyncio.sleep(1.05)
            race_seconds = time.perf_counter()-race_start
            race_bytes = sum(payload_bytes)-race_bytes_start
            deadline = time.monotonic()+duration+5
            while time.monotonic()<deadline:
                state = (await admin.get('/api/admin/state')).json()
                if state['live']['raffle']['status']=='finished':
                    break
                await asyncio.sleep(.25)
            winners=state['live']['raffle']['winners']
            assert state['live']['raffle']['status']=='finished'
            assert len(winners)==min(3,count) and len({w['id'] for w in winners})==len(winners)
            assert users[0]['userId'] in {w['id'] for w in winners}
            assert state['live']['raffle']['participants']==count
            assert not stream_errors, stream_errors
            return {"users":count,"sseConnections":count,"durationSeconds":round(time.perf_counter()-stream_started,2),
                "latency":{name:distribution(values) for name,values in measurements.items()},
                "lockDelivery":distribution(lock_arrivals),"largestPublicPeerSample":largest_peer_sample,
                "raffleSseBytesPerViewerSecond":round(race_bytes/race_seconds/count,1),
                "sseApplicationBytes":sum(payload_bytes),"duplicateVotesAdded":0,
                "uniqueWinners":len(winners),"manualWinnerIncluded":True,"streamErrors":stream_errors,
                "scope":"localhost, single worker, temporary SQLite, no TLS/proxy/cellular simulation"}
        finally:
            for task in streams:
                task.cancel()
            await asyncio.gather(*streams, return_exceptions=True)


PASSWORD = 'local-load-test-' + secrets.token_urlsafe(24)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--users',type=int,default=200)
    parser.add_argument('--seconds',type=int,default=15)
    parser.add_argument('--output',type=Path)
    args=parser.parse_args()
    if not 3<=args.users<=500 or not 12<=args.seconds<=120:
        parser.error('users must be 3..500; seconds must be 12..120')
    with tempfile.TemporaryDirectory(prefix='dankou-load-') as directory:
        sock=socket.socket();sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
        config=Config(db_path=str(Path(directory)/'test.sqlite3'),admin_password=PASSWORD,
            secret_key=secrets.token_urlsafe(48),secure_cookie=False,allowed_origins=(f'http://127.0.0.1:{port}',),vote_interval_ms=0)
        server=uvicorn.Server(uvicorn.Config(create_app(config),log_level='error',access_log=False,timeout_graceful_shutdown=2))
        thread=threading.Thread(target=server.run,kwargs={'sockets':[sock]},daemon=True);thread.start()
        for _ in range(200):
            if server.started:
                break
            time.sleep(.05)
        if not server.started:
            raise RuntimeError('Temporary local server failed to start')
        try:
            report=asyncio.run(exercise(f'http://127.0.0.1:{port}',args.users,args.seconds))
            text=json.dumps(report,ensure_ascii=False,indent=2)
            print(text)
            if args.output:
                args.output.parent.mkdir(parents=True,exist_ok=True);args.output.write_text(text+'\n')
        finally:
            server.should_exit=True;thread.join(timeout=10);sock.close()


if __name__=='__main__':
    main()
