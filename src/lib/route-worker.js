"use strict";

const { parentPort, workerData } = require("node:worker_threads");
const { scan } = require("./route-ledger");
const { reconcile } = require("./route-reconcile");

const { events, status, balances } = scan(workerData);
const result = reconcile(workerData.rows, events);
parentPort.postMessage({ ...result, status, balances });
