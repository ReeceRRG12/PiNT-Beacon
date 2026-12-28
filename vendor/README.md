# Bundled iPerf3 3.22.2

## macOS arm64

The unmodified [ESnet iPerf3 3.22.2 source archive](https://downloads.es.net/pub/iperf/iperf-3.22.2.tar.gz) is stored here so Mac packaging can run offline. Its SHA-256 is `b9c1cc6c7e16152e0fff7921bd3a88d9d242c4670edf4df6ef815e89d9b260a4`.

`package.py` verifies the archive before extraction. It uses the Xcode Command Line Tools to compile the client for Apple Silicon on macOS 12.3 with static libiperf and without OpenSSL. The standard Flow server path uses ordinary iPerf3. Authenticated Flow control is separate.

The build signs `Contents/Helpers/iperf3`, records its digest in the app's signed property list and copies the full upstream licence to `Contents/Resources/iPerf3-LICENSE.txt`. There is no installation step or runtime download.

For upgrades verify the upstream source and checksum, update the version and digest in `package.py`, check the terms and notices, then repeat the packaged [server loopback check](../docs/flow.md).

## Windows x64

`iperf-3.22.2-windows-x64.zip` contains the unchanged client and Cygwin runtime from the [PiNT Flow v0.3 Windows release](https://github.com/ReeceRRG12/PiNT-Flow/releases/tag/v0.3) with their licence files. The archive digest is pinned in `package.py`. Beacon checks the SHA-256 of both files in `beacon/iperf_tool.py` before inspection and again before starting a test. The private engine directory is inside the ZIP installation or the standalone executable's temporary extraction directory.

The [Flow build script](https://github.com/ReeceRRG12/PiNT-Flow/blob/v0.3/scripts/build_iperf.py) uses the same upstream iPerf3 archive. In a Cygwin x86-64 build environment with GCC and Make, unpack the archive and run these commands in the source directory.

```sh
export PATH=/usr/bin:/bin CFLAGS='-O2 -DNOCRYPT' LDFLAGS=-static-libgcc
./configure --disable-shared --without-openssl
make -C src -j2 iperf3.exe
```

The dynamically linked `cygwin1.dll` comes from the unmodified Cygwin 3.6.12-1 package. The [matching source and build recipe](https://github.com/ReeceRRG12/PiNT-Beacon/releases/download/v0.5.0/cygwin-3.6.12-1-src.tar.xz) have SHA-256 `a7568019f048f95a61243b0ab389357947851a33ec50d7f6e8d8542aaee00150`. Extract and run `cygport cygwin.cygport all` with the listed build prerequisites. Keep the matching source, licence texts and checksums with each Windows release.

## PiNT Flow 0.6.7

Beacon uses the same installed wheel for LAN speed tests, managed control and AV.
The source is [PiNT-Flow v0.6.7](https://github.com/ReeceRRG12/PiNT-Flow/tree/v0.6.7)
at commit `034648deb983f5fc96bbbb8d176993092e329c86`.
The SHA-256 of `pint_flow-0.6.7-py3-none-any.whl` is
`0855d567ab301abd8403a704d256c9cfafcd3031fa0e491560a2e05e44a47723`.

This is the wheel used by PiNT Desktop 2.0.5. Its contents match an independent
build from a clean Git archive of the tag with
`python -m pip wheel --no-deps --no-build-isolation --wheel-dir <output> <export>`.
All 50 Python modules and nine data files under `flow/` match the tag byte for byte.
