// Downloads: home of Rune's download management. No downloader exists yet, so this page says so plainly and keeps the
// music-video library (formerly "Upload file") here so nothing is lost. Finished downloads will arrive as normal library songs.
import React from 'react';
import { VideoLibrary } from './Videos.jsx';

/** True only when a platform provides a downloader (none does today). Capability check, not user-agent sniffing. */
const hasDownloader = () => typeof window !== 'undefined' && !!window.runeDesktop?.downloader;

export default function DownloadsPage() {
  return (
    <>
      <div className="section-head"><h1>Downloads</h1></div>
      <div className="notice-card">
        <strong>{hasDownloader() ? 'Downloader ready.' : 'Downloading isn’t available yet.'}</strong>{' '}
        {hasDownloader()
          ? 'Finished downloads are added to your library like any other song.'
          : 'When it arrives it will only handle content you own or have permission to download, and finished files will appear in your library as normal songs. Until then, add your own files from Device files, and keep your music videos below.'}
      </div>
      <VideoLibrary embedded />
    </>
  );
}
