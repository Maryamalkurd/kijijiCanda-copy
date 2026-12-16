export function Help() {
  const openSupport = () => window.dispatchEvent(new Event('open-support'));
  return (
    <div className="wrap narrow helppage">
      <h1>Help center</h1>

      <h2>How it works</h2>
      <ol>
        <li>Browse by category or search by keyword, or type an ad number such as <b>#000123</b>.</li>
        <li>Message the owner, or add the item to your cart from the ad page.</li>
        <li>Pay at checkout. An admin confirms the payment and the item is marked sold.</li>
        <li>Arrange pickup with the seller through Messages.</li>
      </ol>

      <h2>Buying and payments</h2>
      <p>Your cart lives in your dashboard. Checkout covers every item in it at once. A small buyer-protection fee is added to the total. Free items and items without a price are arranged by message.</p>

      <h2>Safety tips</h2>
      <ul>
        <li>Meet in a public place and bring a friend if you can.</li>
        <li>Check the item before you hand over money.</li>
        <li>Never share card numbers or passwords in messages.</li>
        <li>Report anything suspicious to the admin.</li>
      </ul>
      <p className="hint">Messages may be reviewed by site admins to keep the marketplace safe.</p>

      <h2>Need help?</h2>
      <button className="btn" onClick={openSupport}>Message the admin</button>
    </div>
  );
}
