import {describe, it, expect} from 'vitest'
import {solve3x3} from '../src/util/linalg.js'


const close = (a, b, eps = 1e-9) => Math.abs(a - b) < eps


describe('solve3x3', () => {
  it('solves identity system', () => {
    const M = [1, 0, 0,
               0, 1, 0,
               0, 0, 1]
    const r = [4, 5, 6]
    const x = solve3x3(M, r)
    expect(x).toEqual([4, 5, 6])
  })

  it('solves diagonal system', () => {
    const M = [2, 0, 0,
               0, 3, 0,
               0, 0, 4]
    const r = [6, 12, 20]
    const x = solve3x3(M, r)
    expect(close(x[0], 3)).toBe(true)
    expect(close(x[1], 4)).toBe(true)
    expect(close(x[2], 5)).toBe(true)
  })

  it('solves a full-rank dense system', () => {
    //  x +  y +  z =  6
    // 2x +  y - 3z = -7
    // 3x + 2y + 4z = 17
    // → x = -1, y = 4, z = 3 (verified manually)
    const M = [1, 1,  1,
               2, 1, -3,
               3, 2,  4]
    const r = [6, -7, 17]
    const x = solve3x3(M, r)
    expect(close(x[0], -1, 1e-10)).toBe(true)
    expect(close(x[1],  4, 1e-10)).toBe(true)
    expect(close(x[2],  3, 1e-10)).toBe(true)
  })

  it('exercises partial pivoting (zero pivot on first row)', () => {
    //  0x +  y = 1            → swap pivots
    //  2x + 4y = 10
    //  Embedded in a 3x3 with trivial third equation.
    const M = [0, 1, 0,
               2, 4, 0,
               0, 0, 1]
    const r = [1, 10, 7]
    const x = solve3x3(M, r)
    // From rows 1,2: y = 1, x = (10 - 4)/2 = 3; row 3 → z = 7
    expect(close(x[0], 3, 1e-10)).toBe(true)
    expect(close(x[1], 1, 1e-10)).toBe(true)
    expect(close(x[2], 7, 1e-10)).toBe(true)
  })

  it('returns null on a singular system', () => {
    // Rows 2 and 3 are scalar multiples → rank 2.
    const M = [1, 2, 3,
               2, 4, 6,
               4, 8, 12]
    const r = [6, 12, 24]
    expect(solve3x3(M, r)).toBe(null)
  })
})
