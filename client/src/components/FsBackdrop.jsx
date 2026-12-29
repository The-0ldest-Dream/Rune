// Backdrop shared by every full-screen view: the cover enlarged and blurred (or soft colour blobs when there is no cover).
import React from 'react';
import { usePlayer } from '../store/player.jsx';

export default function FsBackdrop() {
  const { current } = usePlayer();
  return current?.cover
    ? <div key={current.cover} className="fs-blur" aria-hidden="true" style={{ backgroundImage: `url("${current.cover}")` }} />
    : <div className="fs-aurora" aria-hidden="true"><i /><i /><i /><i /></div>;
}
