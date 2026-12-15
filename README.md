# Authorization Tool Demo

A local Flask portfolio demo showing a device inventory interface and a configurable authorization workflow.

> Demo only. This project does not connect to or control real devices. Network discovery, SSH, device information access, file delivery, network configuration, and restart operations are simulated. Generated files use a non-production JSON format marked `demo_only` and cannot be accepted by real devices.

## Run locally

```bash
python -m pip install -r requirements.txt
python app.py --host 127.0.0.1 --port 5010
```

Open `http://127.0.0.1:5010/`.

## Contents

- `app.py`: local demo routes and interface workflow
- `device_client.py`: mock adapter; no network connections are made
- `auth_core.py`: demo JSON generation only, no cryptographic signing
- `static/`: browser interface
- `data/`: fictional sample devices and generic feature options

Do not add production credentials, private keys, customer data, or proprietary device protocols to this repository.