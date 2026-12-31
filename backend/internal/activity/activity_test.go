package activity

import (
	"context"
	"errors"
	"testing"
	"time"
)

var errQuiet = errors.New("quiet")

func TestOnlySilenceEndsTheWork(t *testing.T) {
	outer, stopOuter := Watch(context.Background(), 150*time.Millisecond, errQuiet)
	defer stopOuter()
	inner, stopInner := Watch(outer, 150*time.Millisecond, errors.New("inner"))
	defer stopInner()
	for range 10 {
		time.Sleep(30 * time.Millisecond)
		Touch(inner)
	}
	if outer.Err() != nil || inner.Err() != nil {
		t.Fatal("busy work was ended")
	}
	stopInner()
	select {
	case <-outer.Done():
	case <-time.After(5 * time.Second):
		t.Fatal("silent work was not ended")
	}
	if !errors.Is(context.Cause(outer), errQuiet) || !errors.Is(Commit(outer), errQuiet) {
		t.Fatalf("the cause is %v", context.Cause(outer))
	}
}

func TestACommitIsFinal(t *testing.T) {
	ctx, stop := Watch(context.Background(), 30*time.Millisecond, errQuiet)
	defer stop()
	if failure := Commit(ctx); failure != nil {
		t.Fatal(failure)
	}
	Cancel(ctx, errQuiet)
	Touch(ctx)
	time.Sleep(80 * time.Millisecond)
	if ctx.Err() != nil {
		t.Fatal("committed work was ended")
	}
}
