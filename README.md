# ETHICAL METRICS

This repository contains the Ethical Metrics package, which registers the user in the Ethical Metrics server and exposes some of its Dappnode metrics to a monitor-service instance. It has three services: _tor-hidden-service_, _api-ui_ and _prometheus_.

## tor-hidden-service

Runs Tor. It publishes the _prometheus_ service as a hidden service and provides the SOCKS proxy that _api-ui_ uses.

## api-ui

A small Node.js API without a UI. On port 3000, the DAPPMANAGER uses it to register and unregister this Dappnode. Its requests to the Ethical Metrics server always go through Tor. On port 9090 it exposes the instance name to the DMS Prometheus.

| Endpoint                                     | Description                              |
| -------------------------------------------- | ---------------------------------------- |
| `GET /instance`                              | Tor address of this Dappnode             |
| `POST /targets`                              | Register with a `mail` or `tgChannelId`  |
| `DELETE /targets`                            | Unregister                               |
| `POST /target-by-instance`                   | Get the current registration             |
| `GET /package-healthcheck?package=DMS`       | Health of `DMS` or `Exporter`            |

To develop it, use the Node.js version in `api/Dockerfile`:

```sh
cd api
npm ci
npm run format:check
npm run build
npm test
```

## prometheus

The prometheus service starts a Prometheus federated server. This Prometheus server scrapes a set of filtered metrics from the DMS Prometheus server located at _prometheus.dms.dappnode:9090_. The metrics collected by this server are then ready to be scraped by a monitor-service instance.
