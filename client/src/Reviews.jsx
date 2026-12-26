import { useEffect, useState } from 'react';
import { api, ago, stars, adRef } from './lib.js';

const LABELS = ['', 'Poor', 'Fair', 'Good', 'Very good', 'Excellent'];

/* Reviews under an ad. Writing one is only possible after receiving the item (the server enforces it). */
export function Reviews({ ad }) {
  const session = JSON.parse(localStorage.getItem('session') || 'null');
  const [data, setData] = useState(null);
  const load = () => api(`/ads/${ad.id}/reviews`, {}, session?.token).then(setData).catch(() => setData({ reviews: [], count: 0, average: null, can_review: false }));
  useEffect(() => { load(); }, [ad.id]);
  if (!data) return null;
  const mine = data.reviews.find((r) => r.user_id === session?.user.id);
  const remove = async (id) => { await api('/reviews/' + id, { method: 'DELETE' }, session.token); load(); };
  return (
    <section className="reviews">
      <h2>Reviews {data.count > 0 && <small>{stars(data.average)} {data.average.toFixed(1)} ({data.count})</small>}</h2>
      {data.can_review
        ? <p><a className="btn small" href={`#/review/${ad.id}`}>{mine ? 'Edit my review' : 'Write a review'}</a></p>
        : <p className="hint">Only buyers who have received this item can write a review.</p>}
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

/* The page buyers are sent to after pressing "I received it" (#/review/AD?order=ORDER) */
export function ReviewPage({ adId, orderId, token }) {
  const session = JSON.parse(localStorage.getItem('session') || 'null');
  const [ad, setAd] = useState(null);
  const [data, setData] = useState(null);
  const [f, setF] = useState({ rating: 0, comment: '' });
  const [err, setErr] = useState('');
  const [done, setDone] = useState(false);
  const back = orderId ? `/order/${orderId}` : `/ad/${adId}`;
  useEffect(() => {
    api('/ads/' + adId, {}, token).then(setAd).catch((e) => setErr(e.message));
    api(`/ads/${adId}/reviews`, {}, token).then((d) => {
      setData(d);
      const mine = d.reviews.find((r) => r.user_id === session?.user.id);
      if (mine) setF({ rating: mine.rating, comment: mine.comment || '' });
    }).catch((e) => setErr(e.message));
  }, [adId]);
  if (err && !ad) return <p className="empty">{err}</p>;
  if (!ad || !data) return <p className="empty">Loading…</p>;
  if (!data.can_review) return (
    <div className="authpage"><div className="authcard">
      <h1>Reviews</h1>
      <p>You can review an item only after you have received it.</p>
      <a className="btn full" href={`#${back}`}>Back</a>
    </div></div>
  );
  const submit = async (e) => {
    e.preventDefault(); setErr('');
    if (!f.rating) return setErr('Choose a star rating first.');
    try { await api(`/ads/${adId}/reviews`, { method: 'POST', body: f }, token); setDone(true); }
    catch (x) { setErr(x.message); }
  };
  if (done) return (
    <div className="authpage"><div className="authcard">
      <h1>Thank you!</h1>
      <p>Your review of <strong>{ad.title}</strong> was saved.</p>
      <a className="btn full" href={`#/ad/${adId}`}>See it on the ad</a>
      {orderId && <a className="plain" href={`#/order/${orderId}`}>Back to my order</a>}
    </div></div>
  );
  return (
    <div className="authpage">
      <form className="authcard wide" onSubmit={submit}>
        <h1>How was your item?</h1>
        <p className="cmeta"><strong>{ad.title}</strong> · Ad {adRef(ad.id)}</p>
        <fieldset className="starpick">
          <legend>Your rating</legend>
          {[1, 2, 3, 4, 5].map((n) => (
            <label key={n} className={f.rating >= n ? 'on' : ''}>
              <input type="radio" name="rating" value={n} checked={f.rating === n} onChange={() => setF({ ...f, rating: n })} />
              <span aria-hidden="true">★</span><span className="sr">{n} star{n > 1 ? 's' : ''}</span>
            </label>
          ))}
          <span className="cmeta ratingtext">{LABELS[f.rating]}</span>
        </fieldset>
        <label>Comment <small>optional</small>
          <textarea rows="5" maxLength={1000} placeholder="What was good, what could be better?" value={f.comment} onChange={(e) => setF({ ...f, comment: e.target.value })} />
        </label>
        {err && <p className="err" role="alert">{err}</p>}
        <button className="btn full">Post review</button>
        <a className="plain" href={`#${back}`}>Skip for now</a>
      </form>
    </div>
  );
}
