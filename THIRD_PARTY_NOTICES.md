# Third-party notices

## PX4-Autopilot

PX4 is not copied into this repository. The pin is `px4/px4.lock.json`: tag `v1.18.0`, commit `935addf1d6bec6e955b155494a52e7eb4b750eb3`. The MAVLink codec in `src/lib/odin/px4/` is original code for a bounded common-dialect subset. It does not vendor the PX4 tree, the MAVLink C library, MAVSDK, or pymavlink.

- Project: [PX4/PX4-Autopilot](https://github.com/PX4/PX4-Autopilot)
- License: BSD-3-Clause

```
BSD 3-Clause License

Copyright (c) 2012 - 2025, PX4 Development Team
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

* Redistributions of source code must retain the above copyright notice, this
  list of conditions and the following disclaimer.

* Redistributions in binary form must reproduce the above copyright notice,
  this list of conditions and the following disclaimer in the documentation
  and/or other materials provided with the distribution.

* Neither the name of the copyright holder nor the names of its
  contributors may be used to endorse or promote products derived from
  this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

The names PX4 and the PX4 Development Team are used here to identify the upstream project. That is not an endorsement.

Geo routing can download two v2fly datasets. They are not committed. `npm run geo:fetch` checks each official `.sha256sum` asset, checks the bytes, and only then writes `data/geo/`. Other publishers are not used.

## geoip.dat

- Project: [v2fly/geoip](https://github.com/v2fly/geoip)
- Release tag: `202611080027`
- Asset: `geoip.dat`
- SHA-256: `eedb24b3b9fcba27e06b92c0428dab90d9496083091ae4cf39e11387fd99d0e2`
- Project license: [CC-BY-SA-4.0](https://creativecommons.org/licenses/by-sa/4.0/)
- The free IP geolocation data by [DB-IP](https://db-ip.com) is licensed under [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/).

The file is redistributed unchanged. Attribution: v2fly geoip contributors, release `202611080027`.

## geosite.dat

- Project: [v2fly/domain-list-community](https://github.com/v2fly/domain-list-community)
- Release tag: `20261108011013`
- Upstream asset: `dlc.dat`, saved as `geosite.dat`
- SHA-256: `dc4192dd1b644a38276ed06136d26e729fa674d25785adb38c87e040e92376b2`
- License: MIT

```
MIT License

Copyright (c) 2018-2019 V2Ray

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
