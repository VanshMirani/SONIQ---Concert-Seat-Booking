import { api } from './shared.jsx'

let checkout
function loadCheckout() {
  if (window.Razorpay) return Promise.resolve()
  if (!checkout)
    checkout = new Promise((resolve, reject) => {
      const script = document.createElement('script')
      const fail = () => {
        clearTimeout(timer)
        script.remove()
        checkout = null
        reject(new Error('Razorpay could not load. Check your connection and try again.'))
      }
      const timer = setTimeout(fail, 15000)
      script.src = 'https://checkout.razorpay.com/v1/checkout.js'
      script.onload = () => {
        clearTimeout(timer)
        if (window.Razorpay) resolve()
        else fail()
      }
      script.onerror = fail
      document.head.appendChild(script)
    })
  return checkout
}
export async function payTestOrder(hold, user, signal) {
  await loadCheckout()
  const order = await api('/payments/order', { method: 'POST', body: { holdId: hold.id }, signal })
  if (!/^rzp_test_[a-zA-Z0-9]+$/.test(order.keyId) || order.amount !== hold.total || order.currency !== 'INR')
    throw new Error('Invalid Test Mode order.')
  signal.throwIfAborted()
  const response = await new Promise((resolve, reject) => {
    const instance = new window.Razorpay({
      key: order.keyId,
      order_id: order.orderId,
      amount: order.amount,
      currency: order.currency,
      name: 'SONIQ',
      description: hold.concert.name + ' · Test Mode',
      prefill: { name: user.name, email: user.email },
      theme: { color: '#7945dd' },
      retry: { enabled: false },
      handler: resolve,
      modal: {
        ondismiss: () => reject(new Error('Checkout closed. You can retry before your hold expires.')),
      },
    })
    instance.on('payment.failed', () => {
      reject(new Error('Test payment failed. Your seats remain on hold until the timer expires.'))
      instance.close()
    })
    signal.addEventListener('abort', () => instance.close(), { once: true })
    instance.open()
  })
  return api('/payments/verify', { method: 'POST', body: { ...response, holdId: hold.id }, signal })
}
