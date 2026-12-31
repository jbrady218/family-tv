# Family TV

Your own home screen on a Vizio TV, run by a Mac on the same Wi-Fi. Nothing is installed on the TV.

```
curl -fsSL https://raw.githubusercontent.com/jbrady218/family-tv/main/install.sh | bash
```

To turn it off, add ` -s off` to the end of that line.

Designs, photos and the TV's pairing stay on the Mac, in `~/Library/Application Support/Family TV`. None of that is in this repository.

The parts that talk to the TV come from [Homeward](https://github.com/angryjuniper/homeward) (MIT, see `lib/LICENSE-Homeward.txt`). The QR code is drawn by Kazuhiko Arase's QR Code Generator (MIT). Not affiliated with VIZIO.
