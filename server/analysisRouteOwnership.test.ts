import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Route } from 'wouter';
import { Router } from '../client/src/App';

vi.mock('../client/src/pages/Analysis', () => ({ default: () => null }));
afterEach(() => vi.unstubAllGlobals());

describe('Analysis route capture ownership', () => {
  it('keys the actual Analysis route by category, subcategory and motion', () => {
    vi.stubGlobal('React', React);
    const routes = React.Children.toArray(Router().props.children) as React.ReactElement[];
    const route = routes.find(child => child.type === Route && child.props.path === '/analysis/:categoryId/:subcategoryId/:motionId')!;
    expect(route).toBeTruthy();
    const first = route.props.children({ categoryId: 'sports', subcategoryId: 'football', motionId: 'throw' });
    const same = route.props.children({ categoryId: 'sports', subcategoryId: 'football', motionId: 'throw' });
    const second = route.props.children({ categoryId: 'sports', subcategoryId: 'football', motionId: 'punt' });
    const otherSport = route.props.children({ categoryId: 'sports', subcategoryId: 'baseball', motionId: 'throw' });
    expect(first.key).toBe('sports/football/throw');
    expect(same.key).toBe(first.key);
    expect(second.key).not.toBe(first.key);
    expect(otherSport.key).not.toBe(first.key);
  });
});
