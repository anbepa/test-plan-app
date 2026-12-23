import { ComponentFixture, TestBed } from '@angular/core/testing';

import { provideRouter } from '@angular/router';
import { TestCaseRefinerComponent } from './test-case-refiner.component';
import { provideFakePorts } from '../../../../testing/fake-ports';

describe('TestCaseRefinerComponent', () => {
  let component: TestCaseRefinerComponent;
  let fixture: ComponentFixture<TestCaseRefinerComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [TestCaseRefinerComponent],
      providers: [provideRouter([]), ...provideFakePorts()],
    }).compileComponents();

    fixture = TestBed.createComponent(TestCaseRefinerComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
