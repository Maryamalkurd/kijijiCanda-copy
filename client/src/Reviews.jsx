import { useEffect, useState } from 'react';
import { api, ago, stars } from './lib.js';

export function Reviews({ ad }) {
  const session = JSON.parse(localStorage.getItem('session') || 'null');
  const [data, setData] = useState(null);
  const [f, setF] = useState({ rating: 5, comment: '' });
  const [err, setErr] = useState('');
  const load = () => api(`/ads/${ad.id}/reviews`).then(setData).catch(() => setData({ reviews: [], count: 0, average: null }));
  useEffect(() => { load(); }, [ad.id]);
  if (!data) return null;
  const canReview = session && session.user.id !== ad.user_id && ['active', 'sold', 'reserved'].includes(ad.status);
  const submit = async (e) => {
    e.preventDefault(); setErr('');
    try { await api(`/ads/${ad.id}/reviews`, { method: 'POST', body: f }, session.token); setF({ rating: 5, comment: '' }); load(); }
    catch (x) { setErr(x.message); }
  };
  const remove = async (id) => { await api('/reviews/' + id, { method: 'DELETE' }, session.token); load(); };
  return (
    <section className="reviews">
      <h2>Reviews {data.count > 0 && <small>{stars(data.average)} {data.average.toFixed(1)} ({data.count})</small>}</h2>
      {canReview ? (
        <form className="reviewform" onSubmit={submit}>
          <label>Your rating
            <select value={f.rating} onChange={(e) => setF({ ...f, rating: +e.target.value })}>
              {[5, 4, 3, 2, 1].map((n) => <option key={n} value={n}>{stars(n)} ({n})</option>)}
            </select>
          </label>
          <label>Comment <small>optional</small>
            <textarea rows="3" maxLength={1000} value={f.comment} onChange={(e) => setF({ ...f, comment: e.target.value })} />
          </label>
          {err && <p className="err" role="alert">{err}</p>}
          <button className="btn">Post review</button>
        </form>
      ) : !session ? <p className="hint"><a href="#/login">Sign in</a> to leave a review.</p> : null}
      {data.reviews.length === 0 ? <p className="hint">No reviews yet.</p> : (
        <ul className="list">
          {data.reviews.map((r) => (
            <li key={r.id} className="review">
              <strong>{stars(r.rating)}</strong> <span>{r.author}</span>
              {r.verified && <span className="verified"> · Verified buyer</span>}
              <span className="cmeta"> · {ago(r.created_at)}</span>
              {r.comment && <p>{r.comment}</p>}
              {session?.user.id === r.user_id && <button className="plain danger" onClick={() => remove(r.id)}>Delete my review</button>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
