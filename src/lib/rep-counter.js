const CALIBRATION_MS = 500
export const SAMPLE_GAP_MS = 600

const START_SPEED = 0.013
const END_SPEED = 0.006
const MIN_TRAVEL = 0.008
const BRAKE_ACCEL = 0.014
const MIN_REP_MS = 650
const MAX_REP_MS = 12_000

// Acceleration is expressed relative to gravity so the thresholds work with
// sensor values reported in either g or m/s². Travel here is only a signal gate.
export function repCounter(profile) {
  const vectorMotion = profile === 'horizontal' || profile === 'any-axis'
  const verticalSign = profile === 'up-down' ? -1 : 1
  let firstAt = null
  let lastAt = null
  let gx = 0
  let gy = 0
  let gz = 0
  let calibrationSamples = 0
  let acceleration = 0
  let speed = 0
  let ax = 0, ay = 0, az = 0
  let vx = 0, vy = 0, vz = 0
  let axis = null
  let outward = null
  let returning = null
  let count = 0
  let ready = false

  return {
    get lastAt() { return lastAt },
    get ready() { return ready },
    get count() { return count },
    sample(vector, at) {
      if (!vector) return true
      const { x, y, z } = vector
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return true
      if (lastAt !== null && at - lastAt > SAMPLE_GAP_MS) return false
      if (lastAt !== null && at <= lastAt) return true
      const dt = (at - (lastAt ?? at)) / 1000
      lastAt = at
      if (firstAt === null) firstAt = at
      if (at - firstAt < CALIBRATION_MS || calibrationSamples < 5) {
        calibrationSamples++
        gx += (x - gx) / calibrationSamples
        gy += (y - gy) / calibrationSamples
        gz += (z - gz) / calibrationSamples
        return true
      }

      const gSquared = gx ** 2 + gy ** 2 + gz ** 2
      if (gSquared < 0.000001) return false
      ready = true
      const vertical = (x * gx + y * gy + z * gz) / gSquared - 1
      const smoothing = 1 - Math.exp(-dt / 0.065)
      const speedDecay = Math.exp(-dt / 0.8)
      if (vectorMotion) {
        // Seated rows use the plane perpendicular to gravity. Press machines
        // can put the handles on a horizontal or inclined path.
        const gravityPart = profile === 'horizontal' ? 1 + vertical : 1
        const g = Math.sqrt(gSquared)
        ax += ((x - gravityPart * gx) / g - ax) * smoothing
        ay += ((y - gravityPart * gy) / g - ay) * smoothing
        az += ((z - gravityPart * gz) / g - az) * smoothing
        vx = vx * speedDecay + ax * dt
        vy = vy * speedDecay + ay * dt
        vz = vz * speedDecay + az * dt
        const magnitudeSquared = vx ** 2 + vy ** 2 + vz ** 2
        const projected = axis ? vx * axis[0] + vy * axis[1] + vz * axis[2] : 0
        // Let a stronger, nearly perpendicular stroke replace a tentative
        // axis selected during a small movement such as adjusting the grip.
        const betterAxis = !returning && (outward?.travel ?? 0) < MIN_TRAVEL &&
          magnitudeSquared >= (1.5 * START_SPEED) ** 2 && 9 * projected ** 2 < magnitudeSquared
        if ((!axis || betterAxis) && magnitudeSquared >= START_SPEED ** 2) {
          const magnitude = Math.sqrt(magnitudeSquared)
          axis = [-vx / magnitude, -vy / magnitude, -vz / magnitude]
          outward = null
        }
        if (axis) {
          acceleration = ax * axis[0] + ay * axis[1] + az * axis[2]
          speed = vx * axis[0] + vy * axis[1] + vz * axis[2]
        }
      } else {
        acceleration += (verticalSign * vertical - acceleration) * smoothing
        speed = speed * speedDecay + acceleration * dt
      }
      const gravityFollow = 1 - Math.exp(-dt / 2.5)
      gx += (x - gx) * gravityFollow
      gy += (y - gy) * gravityFollow
      gz += (z - gz) * gravityFollow

      if (outward && at - outward.at > MAX_REP_MS) {
        outward = null
        returning = null
        if (vectorMotion) {
          axis = null
          speed = 0
        }
      }
      if (!outward && speed <= -START_SPEED) outward = { at, travel: 0 }
      if (!outward) return true

      if (!returning) {
        if (speed < 0) outward.travel -= speed * dt
        if (speed >= START_SPEED) {
          if (outward.travel >= MIN_TRAVEL) returning = { travel: 0, braked: false }
          else outward = null
        }
      }
      if (returning) {
        if (speed > 0) returning.travel += speed * dt
        if (acceleration < -BRAKE_ACCEL) returning.braked = true
        if (speed <= END_SPEED) {
          // Braking the first stroke can look like a reversal. Require a
          // distinct braking impulse before accepting the return stroke.
          if (returning.braked) {
            if (returning.travel >= MIN_TRAVEL && at - outward.at >= MIN_REP_MS) count++
            outward = null
          }
          returning = null
        }
      }
      return true
    },
  }
}
