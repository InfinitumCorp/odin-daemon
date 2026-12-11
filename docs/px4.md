# PX4 / MAVLink

The tabletop stays the picture. PX4 is an optional flight peer for a local SITL.

PX4-Autopilot is **not** in this repo. `px4/px4.lock.json` pins the upstream tag and commit. License: **BSD-3-Clause**. The notice is in `THIRD_PARTY_NOTICES.md`. Cloning PX4 beside this repo is a local toolchain step. Do not commit that tree, and do not commit `PX4_SITL_*` values.

The codec in `src/lib/odin/px4/` is original TypeScript. It speaks MAVLink 2, the same wire protocol MAVSDK and pymavlink use. Those libraries are not dependencies: this service is TypeScript and deploys as a Cloudflare Worker, which cannot host the C++ SDK or a Python runtime.

## What is wired

`stepExercise` and `resetExercise` call `mirrorToPx4` after the picture is updated.

`flightPlan` reads that picture and builds guidance:

| Tabletop state                                     | What PX4 is told                                                               |
| -------------------------------------------------- | ------------------------------------------------------------------------------ |
| Loiter, search, inspect, relay                     | Offboard position setpoint at the airframe's aim point                         |
| Return to base                                     | `MAV_CMD_NAV_RETURN_TO_LAUNCH`                                                 |
| Intercept, engagement `approved`, ROE `TIGHT`      | Offboard position along the same intercept geometry the tabletop already flies |
| Intercept, engagement `approved`, ROE `HOLD`       | Hold the vehicle's current point. The shot is not released                     |
| Intercept without a matching `approved` engagement | Hold the current point. Nothing is sent toward the track                       |

Approval, denial, ROE, launch, and adopt are unchanged. Observer and analyst still cannot send them. ROE `HOLD` still blocks `resolveAzrail`. A MAVLink datagram cannot become one of those commands. Heartbeats, local position, and command acks update link health only.

The bridge does not send flight termination, servo, relay, or actuator commands. Arming is off unless `PX4_SITL_ARM` is set, and even then param 2 is 0 (no force-arm). Arming is not an engagement approval. A withheld intercept never includes arm.

System ids are assigned to mobile airframes in asset-id order, starting at 1. In the stock scenarios that is AZRAIL-1. Fixed pads (FLOWER, EON) are not vehicles. One UDP socket carries one system id (`PX4_SITL_SYSID`, default 1).

## Run PX4 SITL

Pinned upstream: tag `v1.18.0`, commit `935addf1d6bec6e955b155494a52e7eb4b750eb3`.

```bash
git clone --branch v1.18.0 https://github.com/PX4/PX4-Autopilot.git
cd PX4-Autopilot
git checkout 935addf1d6bec6e955b155494a52e7eb4b750eb3
git submodule update --init --recursive
make px4_sitl gz_x500
```

Instance 0's offboard port, from `ROMFS/px4fmu_common/init.d-posix/px4-rc.mavlink` at that commit: PX4 binds UDP **14580** and sends to **14540**.

In another shell, from this repo, with the address unset until you want the bridge:

```bash
PX4_SITL_ADDR=127.0.0.1:14580 PX4_SITL_BIND=0.0.0.0:14540 npm run dev
```

The dev server publishes after each exercise step and repeats the last plan at 5 Hz so PX4 offboard mode does not time out. `GET /api/odin/health` includes a `px4` object: `transport` (`off`, `udp`, or `unavailable`), whether arm commands are enabled, heartbeat count, and last heartbeat time. It does not include the address.

The bridge runs in the Node process. The Cloudflare Worker reports `transport: "unavailable"` and does not open a UDP socket. Leave `PX4_SITL_ADDR` unset on the Worker.

To arm the SITL from PX4's own shell, use its `commander arm` flow. Setting `PX4_SITL_ARM=1` on the dev server sends `MAV_CMD_COMPONENT_ARM_DISARM` for guidance that is already allowed. It still will not approve a shot.

## Messages

Outbound, from system 255 / component 190:

- `SET_MODE` (11) — PX4 main mode offboard only
- `SET_POSITION_TARGET_LOCAL_NED` (84) — local NED, position only. Tabletop `x` is north, `y` is east, altitude is up
- `COMMAND_LONG` (76) — return-to-launch (20) or arm (400)

Inbound, accepted as telemetry:

- `HEARTBEAT` (0)
- `LOCAL_POSITION_NED` (32)
- `COMMAND_ACK` (77)

Anything else, including a `COMMAND_LONG` aimed at this process, is ignored.
