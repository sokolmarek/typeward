// The files of the current release. The version comes from one JSON file that
// the release script writes, and the names follow the bundler of Tauri, which
// uses a different word for the same processor in every format.
import release from '../data/release.json';

export const version = release.version;

const releases = 'https://github.com/sokolmarek/typeward/releases';
const file = (name: string): string => `${releases}/download/v${version}/${name}`;

interface File {
  /** What the reader looks for: the machine, or the package format. */
  label: string;
  links: { text: string; href: string }[];
}

interface System {
  id: 'windows' | 'macos' | 'linux';
  name: string;
  needs: string;
  guide: string;
  files: File[];
}

export const systems: System[] = [
  {
    id: 'windows',
    name: 'Windows',
    needs: 'Windows 10 or 11, 64-bit',
    guide: '/getting-started/install-windows/',
    files: [
      {
        label: 'Intel or AMD processor',
        links: [{ text: 'x64 installer', href: file(`Typeward_${version}_x64-setup.exe`) }],
      },
      {
        label: 'ARM processor',
        links: [{ text: 'ARM64 installer', href: file(`Typeward_${version}_arm64-setup.exe`) }],
      },
    ],
  },
  {
    id: 'macos',
    name: 'macOS',
    needs: 'macOS 13.3 or newer',
    guide: '/getting-started/install-macos/',
    files: [
      {
        label: 'Apple Silicon (M1 and newer)',
        links: [{ text: 'Apple Silicon disk image', href: file(`Typeward_${version}_aarch64.dmg`) }],
      },
      {
        label: 'Intel processor',
        links: [{ text: 'Intel disk image', href: file(`Typeward_${version}_x64.dmg`) }],
      },
    ],
  },
  {
    id: 'linux',
    name: 'Linux',
    needs: 'glibc 2.35 or newer, and WebKitGTK 4.1',
    guide: '/getting-started/install-linux/',
    files: [
      {
        label: 'AppImage, for every distribution',
        links: [
          { text: 'x86_64', href: file(`Typeward_${version}_amd64.AppImage`) },
          { text: 'ARM64', href: file(`Typeward_${version}_aarch64.AppImage`) },
        ],
      },
      {
        label: '.deb, for Debian and Ubuntu',
        links: [
          { text: 'x86_64', href: file(`Typeward_${version}_amd64.deb`) },
          { text: 'ARM64', href: file(`Typeward_${version}_arm64.deb`) },
        ],
      },
      {
        label: '.rpm, for Fedora and openSUSE',
        links: [
          { text: 'x86_64', href: file(`Typeward-${version}-1.x86_64.rpm`) },
          { text: 'ARM64', href: file(`Typeward-${version}-1.aarch64.rpm`) },
        ],
      },
    ],
  },
];
