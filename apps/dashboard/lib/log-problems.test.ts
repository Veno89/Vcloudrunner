import { describe, expect, it } from 'vitest';

import { findProblem } from './log-problems';

describe('findProblem', () => {
  it('finds problems by level and by words', () => {
    expect(findProblem({ message: 'TypeError: x is not a function' })).toBe('error');
    expect(findProblem({ message: 'Error: listen EADDRINUSE' })).toBe('error');
    expect(findProblem({ message: 'npm error code 1' })).toBe('error');
    expect(findProblem({ message: 'x', level: 'error' })).toBe('error');
    expect(findProblem({ message: '(node:1) Warning: deprecated' })).toBe('warning');
    expect(findProblem({ message: 'Compiled with 0 errors' })).toBe(null);
    expect(findProblem({ message: 'GET /mirrors 200' })).toBe(null);
  });
});
