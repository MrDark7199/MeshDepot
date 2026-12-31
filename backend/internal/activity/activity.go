// Package activity tells work that is slow from work that hangs. A total time
// limit cannot: it cuts a large download short just as it cuts a dead one.
package activity

import (
	"context"
	"io"
	"sync"
	"time"
)

type watchKey struct{}

type watch struct {
	mutex     sync.Mutex
	context   context.Context
	cancel    context.CancelCauseFunc
	timer     *time.Timer
	limit     time.Duration
	parent    *watch
	committed bool
}

// Watch returns a context that ends with cause once Touch was not called for
// limit. The returned function ends it when the work is over.
func Watch(parent context.Context, limit time.Duration, cause error) (context.Context, context.CancelFunc) {
	inner, cancel := context.WithCancelCause(parent)
	watched := &watch{context: inner, cancel: cancel, limit: limit}
	watched.parent, _ = parent.Value(watchKey{}).(*watch)
	watched.timer = time.AfterFunc(limit, func() { watched.end(cause) })
	return context.WithValue(inner, watchKey{}, watched), func() {
		watched.timer.Stop()
		cancel(context.Canceled)
	}
}

func (watched *watch) end(cause error) {
	watched.mutex.Lock()
	defer watched.mutex.Unlock()
	if !watched.committed {
		watched.cancel(cause)
	}
}

// Touch reports that something happened. Without a watch it does nothing.
func Touch(ctx context.Context) {
	watched, _ := ctx.Value(watchKey{}).(*watch)
	for ; watched != nil; watched = watched.parent {
		watched.mutex.Lock()
		if !watched.committed && watched.context.Err() == nil {
			watched.timer.Reset(watched.limit)
		}
		watched.mutex.Unlock()
	}
}

// Cancel ends the watched work, unless it has committed already.
func Cancel(ctx context.Context, cause error) {
	if watched, ok := ctx.Value(watchKey{}).(*watch); ok {
		watched.end(cause)
	}
}

// Commit is asked before results are stored. Nil means that neither the clock
// nor Cancel ends the work from now on, so it is stored completely; an error says
// that nothing may be stored any more, and why.
func Commit(ctx context.Context) error {
	watched, ok := ctx.Value(watchKey{}).(*watch)
	if !ok {
		return context.Cause(ctx)
	}
	watched.mutex.Lock()
	defer watched.mutex.Unlock()
	if ctx.Err() != nil {
		return context.Cause(ctx)
	}
	watched.committed = true
	watched.timer.Stop()
	return nil
}

// Reader counts every read that brings something.
func Reader(ctx context.Context, source io.Reader) io.Reader {
	return reader{ctx, source}
}

type reader struct {
	ctx    context.Context
	source io.Reader
}

func (counted reader) Read(buffer []byte) (int, error) {
	count, failure := counted.source.Read(buffer)
	if count > 0 {
		Touch(counted.ctx)
	}
	return count, failure
}
