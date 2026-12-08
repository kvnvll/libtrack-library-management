import { test } from 'node:test';
import assert from 'node:assert/strict';
import { borrow,returnBook } from '../ai-slop/borrowing.mjs';

test('reject duplicate active borrowing',()=>{
  const book={id:1,available:2};
  const loans=[];
  borrow(book,'Student',loans);
  assert.throws(()=>borrow(book,'Student',loans));
});
test('preserve returned loan history',()=>{
  const book={id:1,available:1};
  const loans=[];
  const loan=borrow(book,'Student',loans);
  returnBook(loan.id,[book],loans);
  assert.equal(loans.length,1);
});
test('prevent checkout of unavailable books',()=>{
  assert.throws(()=>borrow({id:1,available:0},'Student',[]),/unavailable/);
});
